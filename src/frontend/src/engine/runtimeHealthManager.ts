/**
 * RuntimeHealthManager — singleton that monitors per-tier polling freshness,
 * detects missed updates, classifies runtime health per tier, and emits
 * D64Events on degradation and recovery transitions.
 *
 * Health caps:
 *   HEALTHY        → reliability max 100
 *   MINOR_STALENESS → reliability max 79
 *   DEGRADED        → reliability max 59
 *   UNSAFE          → reliability max 39
 *
 * Entry blocking rule (v2):
 *   Entry is blocked ONLY when unsafeReasons.length >= 2 (two or more concurrent
 *   unsafe conditions). A single isolated reason is not enough to block entry.
 *
 * Reliability capping still uses overallHealth class (worst per-tier).
 *
 * unsafeReasons sources:
 *   - CRITICAL_cadence_violation — CRITICAL actual cadence > target * 2.5
 *   - HOT_cadence_violation — HOT actual cadence > target * 2.5
 *   - CRITICAL_skipped_cycles_high — CRITICAL skipped cycles in rolling window >= 3
 *   - HOT_skipped_cycles_high — HOT skipped cycles in rolling window >= 3
 *   - avg_compute_critical_high — CRITICAL avg compute > 200ms
 *   - avg_compute_hot_high — HOT avg compute > 300ms
 *   - stale_critical_symbols — any CRITICAL tier symbols stale (freshness > 1s)
 *   - stale_hot_symbols_high — > 30% of HOT tier symbols are stale
 *   - runtime_health_degraded_multi_tier — >= 2 tiers simultaneously DEGRADED
 */

import {
  D64EventType,
  EventSeverity,
  PriorityTier,
  RuntimeHealth,
} from "../types/d64";
import type { D64Event } from "../types/d64";

// Expected cadence per tier (ms) — must match pollingEngine completed-cycle targets
const TIER_CADENCE_MS: Record<PriorityTier, number> = {
  [PriorityTier.COLD]: 30_000,
  [PriorityTier.WARM]: 5_000,
  [PriorityTier.HOT]: 1_500,
  [PriorityTier.CRITICAL]: 500,
};

/** Reliability cap per health class. */
const HEALTH_RELIABILITY_CAP: Record<RuntimeHealth, number> = {
  [RuntimeHealth.HEALTHY]: 100,
  [RuntimeHealth.MINOR_STALENESS]: 79,
  [RuntimeHealth.DEGRADED]: 59,
  [RuntimeHealth.UNSAFE]: 39,
};

/** Numeric rank for health — higher = worse */
const HEALTH_RANK: Record<RuntimeHealth, number> = {
  [RuntimeHealth.HEALTHY]: 0,
  [RuntimeHealth.MINOR_STALENESS]: 1,
  [RuntimeHealth.DEGRADED]: 2,
  [RuntimeHealth.UNSAFE]: 3,
};

// Per-tier tracking state
interface TierState {
  lastRunAt: number;
  missedCount: number;
  errorCount: number;
  health: RuntimeHealth;
}

function makeTierState(): TierState {
  return {
    lastRunAt: 0,
    missedCount: 0,
    errorCount: 0,
    health: RuntimeHealth.HEALTHY,
  };
}

/** Classify health for a single tier based on how long since last run. */
function classifyTierHealth(
  lastRunAt: number,
  cadenceMs: number,
  now: number,
): RuntimeHealth {
  if (lastRunAt === 0) return RuntimeHealth.DEGRADED; // never ran yet
  const ageMs = now - lastRunAt;
  if (ageMs < cadenceMs) return RuntimeHealth.HEALTHY;
  if (ageMs < cadenceMs * 2) return RuntimeHealth.MINOR_STALENESS;
  if (ageMs < cadenceMs * 3) return RuntimeHealth.DEGRADED;
  return RuntimeHealth.UNSAFE;
}

function worstHealth(a: RuntimeHealth, b: RuntimeHealth): RuntimeHealth {
  return HEALTH_RANK[a] >= HEALTH_RANK[b] ? a : b;
}

// EventBus subscriber type — lightweight functional bus
type EventHandler = (event: D64Event) => void;

/** Per-tier metrics snapshot pushed by the pollingEngine each cycle. */
export interface TierMetricsInput {
  actualCadenceMs: number;
  avgComputeMs: number;
  skippedCyclesInWindow: number;
  staleCriticalCount: number;
  hotTierTotal: number;
  staleHotCount: number;
}

/** Full health report for diagnostics and store integration. */
export interface HealthReport {
  overallHealth: RuntimeHealth;
  perTierHealth: Partial<Record<string, RuntimeHealth>>;
  entryPermitted: boolean;
  entryBlockReason: string;
  reliabilityCap: number;
  unsafeReasons: string[];
}

const ALL_TIERS = [
  PriorityTier.COLD,
  PriorityTier.WARM,
  PriorityTier.HOT,
  PriorityTier.CRITICAL,
] as const;

class RuntimeHealthManager {
  private tierStates: Record<PriorityTier, TierState> = {
    [PriorityTier.COLD]: makeTierState(),
    [PriorityTier.WARM]: makeTierState(),
    [PriorityTier.HOT]: makeTierState(),
    [PriorityTier.CRITICAL]: makeTierState(),
  };

  private overallHealth: RuntimeHealth = RuntimeHealth.HEALTHY;
  private previousOverallHealth: RuntimeHealth = RuntimeHealth.HEALTHY;
  private eventHandlers: EventHandler[] = [];

  /** Current concurrent unsafe reasons — recomputed on each checkHealth/recompute call. */
  private _unsafeReasons: string[] = [];

  /** Latest per-tier metrics for unsafe reason detection. */
  private _tierMetrics: Partial<Record<PriorityTier, TierMetricsInput>> = {};

  // ── Public API ──────────────────────────────────────────────────────────────

  /** Subscribe to D64Events emitted by this manager. Returns unsubscribe fn. */
  onEvent(handler: EventHandler): () => void {
    this.eventHandlers.push(handler);
    return () => {
      this.eventHandlers = this.eventHandlers.filter((h) => h !== handler);
    };
  }

  /** Record that a tier cycle ran successfully (actual completion, not fire-and-forget). */
  recordTierRun(tier: PriorityTier): void {
    const state = this.tierStates[tier];
    state.lastRunAt = Date.now();
    state.missedCount = 0; // reset on successful run
    this.checkHealth();
  }

  /**
   * Push per-tier metrics from pollingEngine so unsafeReasons can evaluate
   * cadence, compute time, and stale counts per tier.
   * Call this after each tier cycle completes.
   */
  recordTierMetrics(tier: PriorityTier, metrics: TierMetricsInput): void {
    this._tierMetrics[tier] = metrics;
    this._recomputeUnsafeReasons();
  }

  /**
   * Mark a cycle as skipped because the tier guard was still locked.
   * If skippedCycles exceeds threshold, force UNSAFE for that tier.
   */
  recordSkippedCycle(tier: PriorityTier, skippedTotal: number): void {
    const state = this.tierStates[tier];
    state.missedCount = skippedTotal;
    // Hard UNSAFE if > 2 skipped in last 10 (caller tracks rolling count)
    if (skippedTotal > 2) {
      const prev = state.health;
      state.health = RuntimeHealth.UNSAFE;
      if (HEALTH_RANK[RuntimeHealth.UNSAFE] > HEALTH_RANK[prev]) {
        this._emitDegradedEvent(tier, prev, RuntimeHealth.UNSAFE, {
          reason: "skipped_cycles_exceeded",
          skippedTotal,
        });
      }
    }
    this._recomputeOverall();
  }

  /**
   * Force UNSAFE for a tier if actual cadence exceeds target * 3.
   * Called by pollingEngine after measuring actualCadenceMs.
   */
  recordCadenceViolation(
    tier: PriorityTier,
    actualCadenceMs: number,
    targetCadenceMs: number,
  ): void {
    if (actualCadenceMs > targetCadenceMs * 3) {
      const state = this.tierStates[tier];
      const prev = state.health;
      state.health = RuntimeHealth.UNSAFE;
      if (HEALTH_RANK[RuntimeHealth.UNSAFE] > HEALTH_RANK[prev]) {
        this._emitDegradedEvent(tier, prev, RuntimeHealth.UNSAFE, {
          reason: "cadence_violation",
          actualCadenceMs,
          targetCadenceMs,
        });
      }
      this._recomputeOverall();
    }
  }

  /** Record an adapter error for a tier — increments error count. */
  recordAdapterError(tier: PriorityTier, error: string): void {
    const state = this.tierStates[tier];
    state.errorCount++;
    // Emit degraded event for repeated adapter errors
    if (state.errorCount % 3 === 0) {
      this._emitDegradedEvent(tier, state.health, RuntimeHealth.DEGRADED, {
        reason: "adapter_error",
        error,
        errorCount: state.errorCount,
      });
    }
  }

  /** Re-evaluate all tiers based on age since last run. Emit events on transitions. */
  checkHealth(): void {
    const now = Date.now();

    for (const tier of ALL_TIERS) {
      const state = this.tierStates[tier];
      const cadenceMs = TIER_CADENCE_MS[tier];
      const newHealth = classifyTierHealth(state.lastRunAt, cadenceMs, now);

      const previousHealth = state.health;

      if (HEALTH_RANK[newHealth] > HEALTH_RANK[previousHealth]) {
        // Health degraded
        const ageMs = state.lastRunAt > 0 ? now - state.lastRunAt : 0;
        const missedCycles = Math.floor(ageMs / cadenceMs);
        state.missedCount = Math.max(state.missedCount, missedCycles);
        this._emitDegradedEvent(tier, previousHealth, newHealth, {
          reason: "missed_updates",
          expectedCadenceMs: cadenceMs,
          actualAgeMs: ageMs,
          missedCycles,
        });
      }

      state.health = newHealth;
    }

    this._recomputeOverall();
  }

  /** Get overall runtime health (worst across all tiers). */
  getOverallHealth(): RuntimeHealth {
    return this.overallHealth;
  }

  /** Get health for a specific tier. */
  getTierHealth(tier: PriorityTier): RuntimeHealth {
    return this.tierStates[tier].health;
  }

  /**
   * Returns false only if unsafeReasons.length >= 2.
   * A single isolated unsafe reason is NOT enough to block entry.
   */
  isEntryPermitted(): boolean {
    return this._unsafeReasons.length < 2;
  }

  /** Get current unsafe reasons array. */
  getUnsafeReasons(): string[] {
    return [...this._unsafeReasons];
  }

  /** Cap a raw reliability score by the given health (or overall health if omitted). */
  capReliability(raw: number, health?: RuntimeHealth): number {
    const h = health ?? this.overallHealth;
    return Math.min(raw, HEALTH_RELIABILITY_CAP[h]);
  }

  /**
   * Full health report — new canonical contract shape.
   * Consumed by d64Store to expose entryBlocked, entryBlockReason, and unsafeReasons.
   */
  getHealthReport(): HealthReport {
    const perTierHealth: Partial<Record<string, RuntimeHealth>> = {};
    for (const tier of ALL_TIERS) {
      perTierHealth[String(tier)] = this.tierStates[tier].health;
    }

    const entryPermitted = this.isEntryPermitted();
    const entryBlockReason = entryPermitted ? "" : this._buildBlockReason();

    return {
      overallHealth: this.overallHealth,
      perTierHealth,
      entryPermitted,
      entryBlockReason,
      reliabilityCap: HEALTH_RELIABILITY_CAP[this.overallHealth],
      unsafeReasons: this.getUnsafeReasons(),
    };
  }

  /** Legacy array-format health report (backward compat for existing diagnostics consumers). */
  getHealthReportLegacy(): {
    tier: PriorityTier;
    health: RuntimeHealth;
    lastRunAt: number;
    missedCount: number;
  }[] {
    return ALL_TIERS.map((tier) => ({
      tier,
      health: this.tierStates[tier].health,
      lastRunAt: this.tierStates[tier].lastRunAt,
      missedCount: this.tierStates[tier].missedCount,
    }));
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private _recomputeOverall(): void {
    let worst: RuntimeHealth = RuntimeHealth.HEALTHY;
    for (const tier of ALL_TIERS) {
      worst = worstHealth(worst, this.tierStates[tier].health);
    }

    const prev = this.overallHealth;
    this.overallHealth = worst;

    // Recompute unsafe reasons whenever overall health changes
    this._recomputeUnsafeReasons();

    // Emit RUNTIME_RESTORED when health recovers to HEALTHY
    if (
      HEALTH_RANK[prev] > HEALTH_RANK[RuntimeHealth.HEALTHY] &&
      worst === RuntimeHealth.HEALTHY
    ) {
      this._emitRestoredEvent();
    }

    this.previousOverallHealth = prev;
  }

  /**
   * Recompute the _unsafeReasons array from all concurrent signal sources.
   * This is the core of the new entry-blocking logic.
   */
  private _recomputeUnsafeReasons(): void {
    const reasons: string[] = [];

    const criticalMetrics = this._tierMetrics[PriorityTier.CRITICAL];
    const hotMetrics = this._tierMetrics[PriorityTier.HOT];

    const criticalTarget = TIER_CADENCE_MS[PriorityTier.CRITICAL];
    const hotTarget = TIER_CADENCE_MS[PriorityTier.HOT];

    // 1. CRITICAL cadence violation (threshold: > target * 2.5)
    if (
      criticalMetrics &&
      criticalMetrics.actualCadenceMs > 0 &&
      criticalMetrics.actualCadenceMs > criticalTarget * 2.5
    ) {
      reasons.push("CRITICAL_cadence_violation");
    }

    // 2. HOT cadence violation (threshold: > target * 2.5)
    if (
      hotMetrics &&
      hotMetrics.actualCadenceMs > 0 &&
      hotMetrics.actualCadenceMs > hotTarget * 2.5
    ) {
      reasons.push("HOT_cadence_violation");
    }

    // 3. CRITICAL skipped cycles high (rolling window >= 3)
    if (criticalMetrics && criticalMetrics.skippedCyclesInWindow >= 3) {
      reasons.push("CRITICAL_skipped_cycles_high");
    }

    // 4. HOT skipped cycles high (rolling window >= 3)
    if (hotMetrics && hotMetrics.skippedCyclesInWindow >= 3) {
      reasons.push("HOT_skipped_cycles_high");
    }

    // 5. CRITICAL avg compute time > 200ms
    if (criticalMetrics && criticalMetrics.avgComputeMs > 200) {
      reasons.push("avg_compute_critical_high");
    }

    // 6. HOT avg compute time > 300ms
    if (hotMetrics && hotMetrics.avgComputeMs > 300) {
      reasons.push("avg_compute_hot_high");
    }

    // 7. Any CRITICAL tier symbols are stale (freshness > 1s)
    if (criticalMetrics && criticalMetrics.staleCriticalCount > 0) {
      reasons.push("stale_critical_symbols");
    }

    // 8. > 30% of HOT tier symbols are stale
    if (
      hotMetrics &&
      hotMetrics.hotTierTotal > 0 &&
      hotMetrics.staleHotCount / hotMetrics.hotTierTotal > 0.3
    ) {
      reasons.push("stale_hot_symbols_high");
    }

    // 9. >= 2 tiers simultaneously DEGRADED
    const degradedTierCount = ALL_TIERS.filter(
      (t) =>
        HEALTH_RANK[this.tierStates[t].health] >=
        HEALTH_RANK[RuntimeHealth.DEGRADED],
    ).length;
    if (degradedTierCount >= 2) {
      reasons.push("runtime_health_degraded_multi_tier");
    }

    this._unsafeReasons = reasons;
  }

  private _buildBlockReason(): string {
    const reasons = this._unsafeReasons;
    if (reasons.length === 0) return "";
    return `Entry blocked — ${reasons.length} concurrent unsafe conditions: ${reasons.join("; ")}`;
  }

  private _emitDegradedEvent(
    tier: PriorityTier,
    previousHealth: RuntimeHealth,
    newHealth: RuntimeHealth,
    metadata: Record<string, unknown>,
  ): void {
    const severity =
      newHealth === RuntimeHealth.UNSAFE
        ? EventSeverity.CRITICAL
        : EventSeverity.WARNING;

    const event: D64Event = {
      eventId: crypto.randomUUID(),
      entityId: `tier_${tier}`,
      type: D64EventType.RUNTIME_DEGRADED,
      severity,
      previousValue: previousHealth,
      newValue: newHealth,
      timestamp: Date.now(),
      summary: `Tier ${tier} runtime degraded: ${previousHealth} → ${newHealth}`,
      metadata: { tier, ...metadata },
    };

    for (const handler of this.eventHandlers) {
      try {
        handler(event);
      } catch {
        // Handlers must not crash the manager
      }
    }
  }

  private _emitRestoredEvent(): void {
    const event: D64Event = {
      eventId: crypto.randomUUID(),
      entityId: "runtime_overall",
      type: D64EventType.RUNTIME_RESTORED,
      severity: EventSeverity.INFO,
      previousValue: this.previousOverallHealth,
      newValue: RuntimeHealth.HEALTHY,
      timestamp: Date.now(),
      summary: "Runtime health restored to HEALTHY — entry permitted",
      metadata: { previousHealth: this.previousOverallHealth },
    };

    for (const handler of this.eventHandlers) {
      try {
        handler(event);
      } catch {
        // Handlers must not crash the manager
      }
    }
  }
}

// Singleton export
export const runtimeHealthManager = new RuntimeHealthManager();
