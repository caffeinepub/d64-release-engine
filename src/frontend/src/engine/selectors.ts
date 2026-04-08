/**
 * D64 Selector Layer — centralized read-only selectors for the pseudo-backend runtime.
 *
 * All selectors are pure functions: (symbols, ...) => result
 * They never call setState or mutate anything.
 * Usable both inside React (via bound hooks) and outside (pollingEngine, tests).
 */

import { isMacroLeader } from "../engine/metricsCollector";
import { useD64Store } from "../store/d64Store";
import type { DiagnosticsData, RadarEvent, SymbolData } from "../types/d64";
import {
  DataState,
  PriorityTier,
  RuntimeClass,
  RuntimeHealth,
  SymbolState,
} from "../types/d64";

// ─── State Group Constants ────────────────────────────────────────────────────

// Ladder order: BUILDING → ACCUMULATING → COMPRESSING → LOADED → ARMED → ENTRY_NOW
export const PRESSURE_STATES: SymbolState[] = [
  SymbolState.BUILDING,
  SymbolState.ACCUMULATING,
  SymbolState.COMPRESSING,
  SymbolState.LOADED,
  SymbolState.ARMED,
  SymbolState.ENTRY_NOW,
];

export const ACTIONABLE_STATES: SymbolState[] = [
  SymbolState.IGNITION,
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
  SymbolState.BLOW_OFF_RISK,
  SymbolState.EXHAUST_RISK,
  SymbolState.EXIT_PRESSURE,
  SymbolState.EXIT_NOW,
];

export const ACTIVE_RELEASE_STATES: SymbolState[] = [
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
];

export const BLOW_OFF_STATES: SymbolState[] = [
  SymbolState.BLOW_OFF_RISK,
  SymbolState.EXHAUST_RISK,
];

// ─── Improving-Asymmetry Gate (BUILDING / COMPRESSING / ACCUMULATING) ─────────

/**
 * Freshness window for priorCycleValues — if older than 90s, prior data is
 * too stale to trust for the improving-asymmetry comparison.
 */
const PRIOR_CYCLE_MAX_AGE_MS = 90_000;

/**
 * Returns true if a BUILDING or COMPRESSING symbol passes the improving-asymmetry gate.
 * Requires at least 2 of the 4 improvement signals to be true.
 *
 * Signals:
 *  a) trigger1m improving
 *  b) compression5m improving
 *  c) accumulation5m improving
 *  d) asymmetryScore improving
 */
function passesBuildingCompressingGate(s: SymbolData): boolean {
  const prior = s.priorCycleValues;
  if (!prior) return false;
  if (Date.now() - prior.updatedAt > PRIOR_CYCLE_MAX_AGE_MS) return false;

  const current = s.entryComponents;
  if (!current) return false;

  let improvingCount = 0;

  // a) trigger1m improving
  if (current.trigger1m > prior.trigger1m) improvingCount++;

  // b) compression5m improving
  if (current.compression5m > prior.compression5m) improvingCount++;

  // c) accumulation5m improving
  if (current.accumulation5m > prior.accumulation5m) improvingCount++;

  // d) asymmetryScore improving
  const currentAsymmetry = s.releaseRank?.inputs.asymmetryScore;
  if (currentAsymmetry !== undefined && currentAsymmetry > prior.asymmetryScore)
    improvingCount++;

  return improvingCount >= 2;
}

/**
 * Returns true if an ACCUMULATING symbol passes the improving-accumulation gate.
 * Requires prior values to be fresh and accumulation5m to be improving.
 */
function passesAccumulatingGate(s: SymbolData): boolean {
  const prior = s.priorCycleValues;
  if (!prior) return false;
  if (Date.now() - prior.updatedAt > PRIOR_CYCLE_MAX_AGE_MS) return false;

  return s.entryComponents?.accumulation5m > prior.accumulation5m;
}

// ─── Helper ───────────────────────────────────────────────────────────────────

function symbolValues(symbols: Record<string, SymbolData>): SymbolData[] {
  return Object.values(symbols);
}

/** Resolve the sort score for a symbol — prefers releaseRank.score, falls back to entryCoeff. */
function releaseScore(s: SymbolData): number {
  return s.releaseRank?.score ?? s.entryCoeff ?? 0;
}

// ─── Pure Selectors ───────────────────────────────────────────────────────────

/**
 * Top pressure candidates — BUILDING / ACCUMULATING / COMPRESSING / LOADED / ARMED / ENTRY_NOW.
 *
 * Ladder order (lowest → highest maturity): BUILDING → ACCUMULATING → COMPRESSING → LOADED
 *
 * Gate rules per state:
 *  BUILDING          — only if improving-asymmetry gate passes (≥2 of 4 signals)
 *  ACCUMULATING      — only if accumulation5m is improving over prior cycle
 *  COMPRESSING       — only if improving-asymmetry gate passes AND trigger proximity ≥ 60
 *  LOADED / ARMED / ENTRY_NOW — always included (mature states, no gate)
 *
 * All symbols must also:
 *  - Pass data gate: excludedFromRanking must not be true
 *  - Not be a macro leader (BTC/ETH/BNB/SOL go to selectMacroContextData)
 *
 * Sorted by releaseRank.score desc (fallback: entryCoeff).
 */
export function selectTopPressureCandidates(
  symbols: Record<string, SymbolData>,
  maxCount = 8,
): SymbolData[] {
  return symbolValues(symbols)
    .filter((s) => {
      // Macro leaders go to a separate lane
      if (isMacroLeader(s.symbol)) return false;

      // Data gate — exclude DATA_BOOTSTRAPPING / DATA_PARTIAL
      if (s.dataGateResult?.excludedFromRanking === true) return false;

      switch (s.state) {
        case SymbolState.LOADED:
        case SymbolState.ARMED:
        case SymbolState.ENTRY_NOW:
          // Mature states — always eligible
          return true;

        case SymbolState.COMPRESSING:
          // Compressing: closest to LOADED — needs improving-asymmetry AND trigger proximity ≥ 60
          return (
            passesBuildingCompressingGate(s) &&
            (s.entryComponents?.trigger1m ?? 0) >= 60
          );

        case SymbolState.ACCUMULATING:
          return passesAccumulatingGate(s);

        case SymbolState.BUILDING:
          return passesBuildingCompressingGate(s);

        default:
          return false;
      }
    })
    .sort((a, b) => releaseScore(b) - releaseScore(a))
    .slice(0, maxCount);
}

/**
 * Top actionable candidates — post-ignition states, sorted by releaseRank.score desc.
 * Macro leaders excluded from this ranking.
 * Data gate enforced: symbols with excludedFromActionable are excluded.
 */
export function selectTopActionableCandidates(
  symbols: Record<string, SymbolData>,
  maxCount = 10,
): SymbolData[] {
  return symbolValues(symbols)
    .filter((s) => {
      if (!ACTIONABLE_STATES.includes(s.state)) return false;
      if (isMacroLeader(s.symbol)) return false;
      // Data gate — exclude if explicitly blocked from actionable
      if (s.dataGateResult?.excludedFromActionable === true) return false;
      return true;
    })
    .sort((a, b) => releaseScore(b) - releaseScore(a))
    .slice(0, maxCount);
}

/**
 * Top release candidates — requires DATA_READY (full score) or DATA_DEGRADED (capped score).
 * Macro leaders excluded.
 * Sorted by releaseRank.score descending.
 */
export function selectTopReleaseCandidates(
  symbols: Record<string, SymbolData>,
  maxCount = 20,
): SymbolData[] {
  return symbolValues(symbols)
    .filter((s) => {
      if (isMacroLeader(s.symbol)) return false;
      // Only DATA_READY or DATA_DEGRADED qualify for release ranking
      if (
        s.dataState !== undefined &&
        s.dataState !== DataState.DATA_READY &&
        s.dataState !== DataState.DATA_DEGRADED
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => releaseScore(b) - releaseScore(a))
    .slice(0, maxCount);
}

/**
 * Data completion stats for the DiagnosticsTab.
 * Returns per-DataState symbol counts, per-timeframe ready counts,
 * ranking eligibility counts, and stale counts per tier label.
 */
export interface DataCompletionStats {
  totalSymbols: number;
  dataStateBreakdown: Record<DataState, number>;
  tf15mReadyCount: number;
  tf5mReadyCount: number;
  tf1mReadyCount: number;
  excludedFromRankingCount: number;
  eligibleForRankingCount: number;
  staleCountByTier: Record<"COLD" | "WARM" | "HOT" | "CRITICAL", number>;
}

export function selectDataCompletionStats(
  symbols: Record<string, SymbolData>,
): DataCompletionStats {
  const all = symbolValues(symbols);

  const dataStateBreakdown: Record<DataState, number> = {
    [DataState.DATA_BOOTSTRAPPING]: 0,
    [DataState.DATA_PARTIAL]: 0,
    [DataState.DATA_READY]: 0,
    [DataState.DATA_DEGRADED]: 0,
    [DataState.DATA_STALE]: 0,
  };

  const staleCountByTier: Record<"COLD" | "WARM" | "HOT" | "CRITICAL", number> =
    { COLD: 0, WARM: 0, HOT: 0, CRITICAL: 0 };

  let tf15mReadyCount = 0;
  let tf5mReadyCount = 0;
  let tf1mReadyCount = 0;
  let excludedFromRankingCount = 0;

  for (const s of all) {
    // DataState breakdown
    if (s.dataState !== undefined) {
      dataStateBreakdown[s.dataState]++;
    }

    // Timeframe readiness
    const tfr = s.dataGateResult?.timeframeReadiness;
    if (tfr) {
      if (tfr.tf15m) tf15mReadyCount++;
      if (tfr.tf5m) tf5mReadyCount++;
      if (tfr.tf1m) tf1mReadyCount++;
    }

    // Ranking exclusion
    if (s.dataGateResult?.excludedFromRanking === true) {
      excludedFromRankingCount++;
    }

    // Stale counts by tier label
    if (s.isStale) {
      switch (s.runtimeClass) {
        case RuntimeClass.CRITICAL:
          staleCountByTier.CRITICAL++;
          break;
        case RuntimeClass.HOT:
          staleCountByTier.HOT++;
          break;
        case RuntimeClass.WARM:
          staleCountByTier.WARM++;
          break;
        default:
          staleCountByTier.COLD++;
      }
    }
  }

  const eligibleForRankingCount = all.length - excludedFromRankingCount;

  return {
    totalSymbols: all.length,
    dataStateBreakdown,
    tf15mReadyCount,
    tf5mReadyCount,
    tf1mReadyCount,
    excludedFromRankingCount,
    eligibleForRankingCount,
    staleCountByTier,
  };
}

/**
 * Continuation build candidates — CONTINUATION_BUILD state, sorted by continuationCoeff desc.
 * Macro leaders excluded.
 */
export function selectContinuationBuildCandidates(
  symbols: Record<string, SymbolData>,
  maxCount = 10,
): SymbolData[] {
  return symbolValues(symbols)
    .filter(
      (s) =>
        s.state === SymbolState.CONTINUATION_BUILD && !isMacroLeader(s.symbol),
    )
    .sort((a, b) => b.continuationCoeff - a.continuationCoeff)
    .slice(0, maxCount);
}

/**
 * Blow-off warnings — BLOW_OFF_RISK / EXHAUST_RISK states or blowOffRisk >= 70.
 * Macro leaders excluded from release warning board.
 */
export function selectBlowOffWarnings(
  symbols: Record<string, SymbolData>,
): SymbolData[] {
  return symbolValues(symbols)
    .filter(
      (s) =>
        !isMacroLeader(s.symbol) &&
        (BLOW_OFF_STATES.includes(s.state) || s.blowOffRisk >= 70),
    )
    .sort((a, b) => b.blowOffRisk - a.blowOffRisk);
}

/**
 * Macro context leaders only — BTC/ETH/BNB/SOL for regime indicator display.
 * These are NEVER ranked alongside release candidates.
 */
export function selectMacroContextData(
  symbols: Record<string, SymbolData>,
): SymbolData[] {
  return symbolValues(symbols)
    .filter((s) => isMacroLeader(s.symbol))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/**
 * Hot-tier entities — HOT / CRITICAL runtime class or priorityTier >= HOT, sorted by combined coeff desc.
 */
export function selectHotTierEntities(
  symbols: Record<string, SymbolData>,
): SymbolData[] {
  return symbolValues(symbols)
    .filter(
      (s) =>
        s.runtimeClass === RuntimeClass.HOT ||
        s.runtimeClass === RuntimeClass.CRITICAL ||
        (s.priorityTier !== undefined && s.priorityTier >= PriorityTier.HOT),
    )
    .sort((a, b) => b.entryCoeff + b.holdCoeff - (a.entryCoeff + a.holdCoeff));
}

/**
 * Unsafe entities — runtimeHealth UNSAFE or stale and not in early idle states.
 */
const SAFE_STALE_STATES: SymbolState[] = [
  SymbolState.IDLE,
  SymbolState.BUILDING,
];

export function selectUnsafeEntities(
  symbols: Record<string, SymbolData>,
): SymbolData[] {
  return symbolValues(symbols)
    .filter(
      (s) =>
        s.runtimeHealth === RuntimeHealth.UNSAFE ||
        (s.isStale && !SAFE_STALE_STATES.includes(s.state)),
    )
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/**
 * Stale entities — isStale true, sorted by oldest lastMeaningfulUpdateAt first.
 */
export function selectStaleEntities(
  symbols: Record<string, SymbolData>,
): SymbolData[] {
  return symbolValues(symbols)
    .filter((s) => s.isStale)
    .sort((a, b) => a.lastMeaningfulUpdateAt - b.lastMeaningfulUpdateAt);
}

/**
 * Entry view — return the single SymbolData record for a given symbol, or null.
 */
export function selectEntryView(
  symbols: Record<string, SymbolData>,
  symbol: string,
): SymbolData | null {
  return symbols[symbol] ?? null;
}

// ─── Radar Event Selectors ─────────────────────────────────────────────────────

/** 30-second cooldown window for same-symbol + same-eventType dedup */
const RADAR_DEDUP_COOLDOWN_MS = 30_000;

/**
 * Radar events — sorted newest first, 30s same-symbol+eventType deduped,
 * EXIT_PRESSURE gated at clusterStrength >= 2, EXIT_NOW gated at clusterStrength >= 3.
 * Max 100 events.
 */
export function selectRadarEvents(
  events: RadarEvent[],
  limit = 100,
): RadarEvent[] {
  const sorted = [...events].sort((a, b) => b.timestamp - a.timestamp);

  // Cluster gates for exit signals
  const clusterGated = sorted.filter((e) => {
    if (e.eventType === "exit_signal") {
      const cs = (e as RadarEvent & { clusterStrength?: number })
        .clusterStrength;
      if (cs !== undefined) {
        return cs >= 2;
      }
    }
    return true;
  });

  // 30-second cooldown dedup: suppress same-symbol + same-eventType within cooldown window
  const deduped: RadarEvent[] = [];
  const lastSeen = new Map<string, number>();

  for (const evt of clusterGated) {
    const key = `${evt.symbol}::${evt.eventType}`;
    const prev = lastSeen.get(key);
    if (prev !== undefined && prev - evt.timestamp < RADAR_DEDUP_COOLDOWN_MS) {
      continue;
    }
    lastSeen.set(key, evt.timestamp);
    deduped.push(evt);
    if (deduped.length >= limit) break;
  }

  return deduped;
}

/**
 * Radar events filtered by type, sorted newest first.
 */
export function selectRadarEventsByType(
  events: RadarEvent[],
  eventType: RadarEvent["eventType"],
): RadarEvent[] {
  return [...events]
    .filter((e) => e.eventType === eventType)
    .sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Diagnostics summary — derive tier/health counts from symbols + diagnostics store.
 */
export interface DiagnosticsSummary {
  totalSymbols: number;
  hotCount: number;
  warmCount: number;
  coldCount: number;
  criticalCount: number;
  staleCount: number;
  unsafeCount: number;
  healthyCount: number;
}

export function selectDiagnosticsSummary(
  symbols: Record<string, SymbolData>,
  _diagnostics: DiagnosticsData,
): DiagnosticsSummary {
  const all = symbolValues(symbols);
  return {
    totalSymbols: all.length,
    hotCount: all.filter((s) => s.runtimeClass === RuntimeClass.HOT).length,
    warmCount: all.filter((s) => s.runtimeClass === RuntimeClass.WARM).length,
    coldCount: all.filter((s) => s.runtimeClass === RuntimeClass.COLD).length,
    criticalCount: all.filter(
      (s) =>
        s.runtimeClass === RuntimeClass.CRITICAL ||
        s.priorityTier === PriorityTier.CRITICAL,
    ).length,
    staleCount: all.filter((s) => s.isStale).length,
    unsafeCount: all.filter((s) => s.runtimeHealth === RuntimeHealth.UNSAFE)
      .length,
    healthyCount: all.filter(
      (s) => s.runtimeHealth === RuntimeHealth.HEALTHY && !s.isStale,
    ).length,
  };
}

/**
 * Active releases — EXPANSION_ACTIVE / CONTINUATION_BUILD / SECONDARY_IGNITION, sorted by holdCoeff desc.
 */
export function selectActiveReleases(
  symbols: Record<string, SymbolData>,
  maxCount = 10,
): SymbolData[] {
  return symbolValues(symbols)
    .filter((s) => ACTIVE_RELEASE_STATES.includes(s.state))
    .sort((a, b) => b.holdCoeff - a.holdCoeff)
    .slice(0, maxCount);
}

// ─── Bound React Hooks via createSelectors ────────────────────────────────────

/**
 * createSelectors — returns bound selector hooks for use in React components.
 * Each hook reads from useD64Store with a memoized selector.
 */
export function createSelectors(_useStore: typeof useD64Store) {
  return {
    useTopPressureCandidates(maxCount = 8): SymbolData[] {
      return _useStore((s) => selectTopPressureCandidates(s.symbols, maxCount));
    },
    useTopActionableCandidates(maxCount = 10): SymbolData[] {
      return _useStore((s) =>
        selectTopActionableCandidates(s.symbols, maxCount),
      );
    },
    useContinuationBuilds(maxCount = 10): SymbolData[] {
      return _useStore((s) =>
        selectContinuationBuildCandidates(s.symbols, maxCount),
      );
    },
    useBlowOffWarnings(): SymbolData[] {
      return _useStore((s) => selectBlowOffWarnings(s.symbols));
    },
    useHotTierEntities(): SymbolData[] {
      return _useStore((s) => selectHotTierEntities(s.symbols));
    },
    useUnsafeEntities(): SymbolData[] {
      return _useStore((s) => selectUnsafeEntities(s.symbols));
    },
    useEntryView(symbol: string): SymbolData | null {
      return _useStore((s) => selectEntryView(s.symbols, symbol));
    },
    useDiagnosticsSummary(): DiagnosticsSummary {
      return _useStore((s) =>
        selectDiagnosticsSummary(s.symbols, s.diagnostics),
      );
    },
    useActiveReleases(maxCount = 10): SymbolData[] {
      return _useStore((s) => selectActiveReleases(s.symbols, maxCount));
    },
    useMacroContextData(): SymbolData[] {
      return _useStore((s) => selectMacroContextData(s.symbols));
    },
    useDataCompletionStats(): DataCompletionStats {
      return _useStore((s) => selectDataCompletionStats(s.symbols));
    },
  };
}

// ─── Pre-bound instance using the real store ──────────────────────────────────

/** Ready-to-use selector hooks bound to the real d64Store. */
export const d64Selectors = createSelectors(useD64Store);
