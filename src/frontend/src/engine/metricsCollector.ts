/**
 * MetricsCollector — singleton for runtime observability.
 * Tracks per-tier compute times, cadence physics, cache hit/miss,
 * event emission, UI flush, and local persistence write counts.
 * Rolling windows prevent unbounded growth.
 */

import { PriorityTier } from "../types/d64";
import type { RuntimeMetrics, SymbolData, TierMetrics } from "../types/d64";

// Stale thresholds per tier (ms)
const TIER_STALE_THRESHOLD_MS: Record<PriorityTier, number> = {
  [PriorityTier.COLD]: 8_000,
  [PriorityTier.WARM]: 4_000,
  [PriorityTier.HOT]: 2_000,
  [PriorityTier.CRITICAL]: 1_000,
};

// ─── TierPhysics ──────────────────────────────────────────────────────────────

/** Completed-cycle physics snapshot for a single tier. */
export interface TierPhysics {
  /** Target cadence in ms (nominal timer target). */
  targetCadenceMs: number;
  /** Actual measured cadence between last two cycle starts. 0 if < 2 cycles. */
  actualCadenceMs: number;
  /** Rolling average compute time (last 20 cycles). */
  avgComputeTimeMs: number;
  /** Number of skipped cycles (guard was locked when schedule fired). */
  skippedCycles: number;
  /** Approximate depth of pending work that wasn't processed this cycle. */
  backlogDepth: number;
  /** Timestamp of last completed cycle start. */
  lastRunAt: number;
}

// Target cadences must match pollingEngine tier timings
const TIER_TARGET_MS: Record<PriorityTier, number> = {
  [PriorityTier.COLD]: 30_000,
  [PriorityTier.WARM]: 5_000,
  [PriorityTier.HOT]: 1_500,
  [PriorityTier.CRITICAL]: 500,
};

const COMPUTE_WINDOW = 20; // rolling window for avg compute time
const CADENCE_WINDOW = 20; // rolling window for cadence samples

interface TierCycleState {
  cycleStartTimes: number[]; // rolling window of cycle start timestamps
  computeTimes: number[]; // rolling window of (end - start) durations
  lastCycleStartAt: number;
  lastCycleEndAt: number;
  skippedCycles: number;
  backlogDepth: number;
}

interface TierCounters {
  symbolCount: number;
  computeTimes: number[];
  totalComputes: number;
  eventsEmitted: number;
  cacheHits: number;
  cacheMisses: number;
}

function makeTierCycleState(): TierCycleState {
  return {
    cycleStartTimes: [],
    computeTimes: [],
    lastCycleStartAt: 0,
    lastCycleEndAt: 0,
    skippedCycles: 0,
    backlogDepth: 0,
  };
}

function makeTierCounters(): TierCounters {
  return {
    symbolCount: 0,
    computeTimes: [],
    totalComputes: 0,
    eventsEmitted: 0,
    cacheHits: 0,
    cacheMisses: 0,
  };
}

function avg(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function pushRolling(arr: number[], value: number, maxLen: number): void {
  arr.push(value);
  if (arr.length > maxLen) arr.shift();
}

// ─── MetricsCollector ─────────────────────────────────────────────────────────

class MetricsCollector {
  private tierCycle: Record<PriorityTier, TierCycleState> = {
    [PriorityTier.COLD]: makeTierCycleState(),
    [PriorityTier.WARM]: makeTierCycleState(),
    [PriorityTier.HOT]: makeTierCycleState(),
    [PriorityTier.CRITICAL]: makeTierCycleState(),
  };

  private tierCounters: Record<PriorityTier, TierCounters> = {
    [PriorityTier.COLD]: makeTierCounters(),
    [PriorityTier.WARM]: makeTierCounters(),
    [PriorityTier.HOT]: makeTierCounters(),
    [PriorityTier.CRITICAL]: makeTierCounters(),
  };

  private totalEventsEmitted = 0;
  private eventSpamSuppressed = 0;
  private uiFlushTimes: number[] = [];
  private localPersistWrites = 0;

  // ── Deep compute tracking ──────────────────────────────────────────────────

  /** Set of symbols currently running deepCompute — updated by pollingEngine. */
  private activeDeepComputeSet: Set<string> = new Set();

  /** Called by pollingEngine when deepCompute begins for a symbol. */
  registerDeepComputeStart(symbol: string): void {
    this.activeDeepComputeSet.add(symbol);
  }

  /** Called by pollingEngine when deepCompute ends (success or error) for a symbol. */
  registerDeepComputeEnd(symbol: string): void {
    this.activeDeepComputeSet.delete(symbol);
  }

  /** Returns symbols currently in deepCompute. Used by DiagnosticsTab (1s poll). */
  getDeepComputeSymbols(): string[] {
    return Array.from(this.activeDeepComputeSet);
  }

  // ── Per-tier stale counts ──────────────────────────────────────────────────

  /**
   * Count symbols in each tier whose freshness exceeds that tier's stale threshold.
   * Receives current symbol list from the caller (DiagnosticsTab or pollingEngine).
   */
  getPerTierStaleCounts(symbols: SymbolData[]): Record<PriorityTier, number> {
    const result: Record<PriorityTier, number> = {
      [PriorityTier.COLD]: 0,
      [PriorityTier.WARM]: 0,
      [PriorityTier.HOT]: 0,
      [PriorityTier.CRITICAL]: 0,
    };
    const now = Date.now();
    for (const sym of symbols) {
      const tier = sym.priorityTier ?? PriorityTier.COLD;
      const threshold = TIER_STALE_THRESHOLD_MS[tier];
      const ageMs =
        sym.lastUpdated > 0 ? now - sym.lastUpdated : Number.POSITIVE_INFINITY;
      if (ageMs > threshold) {
        result[tier] += 1;
      }
    }
    return result;
  }

  // ── Discovery / Decision counts ────────────────────────────────────────────

  /** Count symbols in DISCOVERY vs DECISION mode. */
  getDiscoveryDecisionCounts(symbols: SymbolData[]): {
    discoveryCount: number;
    decisionCount: number;
    total: number;
    decisionPct: number;
  } {
    let discoveryCount = 0;
    let decisionCount = 0;
    for (const sym of symbols) {
      if (sym.discoveryMode === "DECISION") {
        decisionCount += 1;
      } else {
        discoveryCount += 1;
      }
    }
    const total = symbols.length;
    const decisionPct = total > 0 ? (decisionCount / total) * 100 : 0;
    return { discoveryCount, decisionCount, total, decisionPct };
  }

  // ── Unsafe reasons pass-through ────────────────────────────────────────────

  /** Unsafe reasons maintained by RuntimeHealthManager, set here for centralized access. */
  private _unsafeReasons: string[] = [];

  /** Called by RuntimeHealthManager (or pollingEngine) to update current unsafe reasons. */
  setUnsafeReasons(reasons: string[]): void {
    this._unsafeReasons = reasons;
  }

  /** Returns current unsafe-for-action reasons. */
  getUnsafeReasons(): string[] {
    return this._unsafeReasons;
  }

  // ── Cycle physics ──────────────────────────────────────────────────────────

  /**
   * Call at the start of each tier cycle (before any async work).
   * Returns the start timestamp for pairing with recordTierCycleEnd.
   */
  recordTierCycleStart(tier: PriorityTier, timestamp: number): void {
    const cs = this.tierCycle[tier];
    cs.lastCycleStartAt = timestamp;
    pushRolling(cs.cycleStartTimes, timestamp, CADENCE_WINDOW);
  }

  /**
   * Call at the end of each tier cycle (after all work is done).
   * Computes and stores the compute duration for this cycle.
   */
  recordTierCycleEnd(tier: PriorityTier, timestamp: number): void {
    const cs = this.tierCycle[tier];
    if (cs.lastCycleStartAt > 0) {
      const durationMs = timestamp - cs.lastCycleStartAt;
      pushRolling(cs.computeTimes, durationMs, COMPUTE_WINDOW);
    }
    cs.lastCycleEndAt = timestamp;
  }

  /** Record that a cycle was skipped because the tier guard was still locked. */
  recordSkippedCycle(tier: PriorityTier): void {
    this.tierCycle[tier].skippedCycles += 1;
  }

  /** Update backlog depth estimate for a tier. */
  setBacklogDepth(tier: PriorityTier, depth: number): void {
    this.tierCycle[tier].backlogDepth = depth;
  }

  /**
   * Get complete TierPhysics snapshot for all 4 tiers.
   * Consumed by DiagnosticsTab via d64Store.diagnosticPhysics.
   */
  getTierPhysics(): Record<PriorityTier, TierPhysics> {
    const result = {} as Record<PriorityTier, TierPhysics>;
    for (const tier of [
      PriorityTier.COLD,
      PriorityTier.WARM,
      PriorityTier.HOT,
      PriorityTier.CRITICAL,
    ] as PriorityTier[]) {
      result[tier] = this.buildTierPhysics(tier);
    }
    return result;
  }

  private buildTierPhysics(tier: PriorityTier): TierPhysics {
    const cs = this.tierCycle[tier];
    const starts = cs.cycleStartTimes;

    // Actual cadence = difference between last two cycle starts
    let actualCadenceMs = 0;
    if (starts.length >= 2) {
      actualCadenceMs = starts[starts.length - 1] - starts[starts.length - 2];
    }

    return {
      targetCadenceMs: TIER_TARGET_MS[tier],
      actualCadenceMs,
      avgComputeTimeMs: avg(cs.computeTimes),
      skippedCycles: cs.skippedCycles,
      backlogDepth: cs.backlogDepth,
      lastRunAt: cs.lastCycleStartAt,
    };
  }

  // ── Legacy compute tracking (kept for RuntimeMetrics compat) ──────────────

  /** Record a compute pass for a tier, including duration in ms. */
  recordCompute(tier: PriorityTier, durationMs: number): void {
    const c = this.tierCounters[tier];
    pushRolling(c.computeTimes, durationMs, COMPUTE_WINDOW);
    c.totalComputes += 1;
  }

  /** Record a meaningful event emitted, optionally tied to a tier. */
  recordEventEmitted(tier?: PriorityTier): void {
    if (tier !== undefined) {
      this.tierCounters[tier].eventsEmitted += 1;
    }
    this.totalEventsEmitted += 1;
  }

  /** Record an event that was suppressed as spam. */
  recordEventSuppressed(): void {
    this.eventSpamSuppressed += 1;
  }

  /** Record a cache hit for a tier. */
  recordCacheHit(tier: PriorityTier): void {
    this.tierCounters[tier].cacheHits += 1;
  }

  /** Record a cache miss for a tier. */
  recordCacheMiss(tier: PriorityTier): void {
    this.tierCounters[tier].cacheMisses += 1;
  }

  /** Record a UI flush duration (rolling window of 20). */
  recordUiFlush(durationMs: number): void {
    pushRolling(this.uiFlushTimes, durationMs, 20);
  }

  /** Record a local persistence (localStorage) write. */
  recordPersistWrite(): void {
    this.localPersistWrites += 1;
  }

  /** Sync symbol counts per tier from the current rotation state. */
  updateSymbolCounts(counts: Record<PriorityTier, number>): void {
    for (const tier of [
      PriorityTier.COLD,
      PriorityTier.WARM,
      PriorityTier.HOT,
      PriorityTier.CRITICAL,
    ] as PriorityTier[]) {
      this.tierCounters[tier].symbolCount = counts[tier] ?? 0;
    }
  }

  /** Build a full RuntimeMetrics snapshot. */
  getMetrics(): RuntimeMetrics {
    const tierMetrics = {} as Record<PriorityTier, TierMetrics>;
    for (const tier of [
      PriorityTier.COLD,
      PriorityTier.WARM,
      PriorityTier.HOT,
      PriorityTier.CRITICAL,
    ] as PriorityTier[]) {
      tierMetrics[tier] = this.buildTierMetrics(tier);
    }

    return {
      collectedAt: Date.now(),
      tierMetrics,
      totalEventsEmitted: this.totalEventsEmitted,
      eventSpamSuppressed: this.eventSpamSuppressed,
      avgUiFlushMs: avg(this.uiFlushTimes),
      localPersistWrites: this.localPersistWrites,
    };
  }

  /** Get metrics for a specific tier only. */
  getTierMetrics(tier: PriorityTier): TierMetrics {
    return this.buildTierMetrics(tier);
  }

  /** Reset all counters. Intended for testing. */
  reset(): void {
    for (const tier of [
      PriorityTier.COLD,
      PriorityTier.WARM,
      PriorityTier.HOT,
      PriorityTier.CRITICAL,
    ] as PriorityTier[]) {
      this.tierCounters[tier] = makeTierCounters();
      this.tierCycle[tier] = makeTierCycleState();
    }
    this.totalEventsEmitted = 0;
    this.eventSpamSuppressed = 0;
    this.uiFlushTimes = [];
    this.localPersistWrites = 0;
  }

  private buildTierMetrics(tier: PriorityTier): TierMetrics {
    const c = this.tierCounters[tier];
    return {
      tier,
      symbolCount: c.symbolCount,
      avgComputeMs: avg(c.computeTimes),
      totalComputes: c.totalComputes,
      eventsEmitted: c.eventsEmitted,
      cacheHits: c.cacheHits,
      cacheMisses: c.cacheMisses,
    };
  }
}

export const metricsCollector = new MetricsCollector();

// ─── Macro leader constants (shared across engine modules) ────────────────────

/** Symbols treated as macro context leaders — separated from release candidates. */
export const MACRO_LEADER_COHORT: string[] = [
  "BTCUSDT",
  "ETHUSDT",
  "BNBUSDT",
  "SOLUSDT",
];

/**
 * Returns true if the symbol is a macro leader (BTC/ETH/BNB/SOL).
 * Macro leaders are never promoted to HOT/CRITICAL via standard release scoring;
 * they are tracked for context only unless explicitly selected by the operator.
 */
export function isMacroLeader(symbol: string): boolean {
  return MACRO_LEADER_COHORT.includes(symbol);
}
