/**
 * Data Pipeline: classifyDataState()
 *
 * Evaluates candle completeness and freshness for a symbol across all three timeframes
 * and returns a DataGateResult that drives ranking exclusion and explicit diagnostic labels.
 *
 * States:
 *   DATA_BOOTSTRAPPING — all timeframes empty, initial fetch not yet done
 *   DATA_PARTIAL       — at least one timeframe below minimum candle count
 *   DATA_READY         — all timeframes meet minimum candle count requirements
 *   DATA_DEGRADED      — was previously DATA_READY, now fallen below minimum
 *   DATA_STALE         — data older than tier-specific stale threshold
 *
 * Tier-specific stale thresholds (ms):
 *   CRITICAL: 15 000
 *   HOT:      30 000
 *   WARM:     60 000
 *   COLD:    120 000
 */

import type { DataGateResult, TimeframeReadiness } from "../types/d64";
import { DataState, PriorityTier } from "../types/d64";

// ── Minimum candle counts ─────────────────────────────────────────────────────

/** Minimum 15m candles for valid context analysis */
const MIN_15M = 10;
/** Minimum 5m candles for valid setup analysis */
const MIN_5M = 20;
/** Minimum 1m candles for valid trigger analysis */
const MIN_1M = 5;

// ── Stale thresholds per tier (ms) ───────────────────────────────────────────

const STALE_THRESHOLDS: Record<PriorityTier, number> = {
  [PriorityTier.CRITICAL]: 15_000,
  [PriorityTier.HOT]: 30_000,
  [PriorityTier.WARM]: 60_000,
  [PriorityTier.COLD]: 120_000,
};

/**
 * Classify the data completeness state for a single symbol.
 *
 * @param count15m       - number of 15m candles currently available
 * @param count5m        - number of 5m candles currently available
 * @param count1m        - number of 1m candles currently available
 * @param lastPollAt     - epoch-ms of last successful poll (0 if never polled)
 * @param tier           - current priority tier (drives stale threshold)
 * @param lastDataState  - the DataState from the prior cycle (for DATA_DEGRADED detection)
 */
export function classifyDataState(
  count15m: number,
  count5m: number,
  count1m: number,
  lastPollAt: number,
  tier: PriorityTier,
  lastDataState: DataState | undefined,
): DataGateResult {
  const tf15m = count15m >= MIN_15M;
  const tf5m = count5m >= MIN_5M;
  const tf1m = count1m >= MIN_1M;

  const timeframeReadiness: TimeframeReadiness = {
    tf15m,
    tf5m,
    tf1m,
    tf15mCount: count15m,
    tf5mCount: count5m,
    tf1mCount: count1m,
  };

  const allReady = tf15m && tf5m && tf1m;
  const allEmpty = count15m === 0 && count5m === 0 && count1m === 0;

  // ── Stale check ─────────────────────────────────────────────────────────────
  const staleThresholdMs = STALE_THRESHOLDS[tier];
  const ageMs =
    lastPollAt > 0 ? Date.now() - lastPollAt : Number.POSITIVE_INFINITY;
  const isStale = ageMs > staleThresholdMs;

  if (isStale && lastPollAt > 0) {
    return {
      passed: false,
      state: DataState.DATA_STALE,
      reason: buildStaleReason(ageMs, staleThresholdMs),
      excludedFromRanking: false, // stale but ranked with score cap
      excludedFromActionable: true,
      timeframeReadiness,
    };
  }

  // ── Bootstrapping ────────────────────────────────────────────────────────────
  if (allEmpty) {
    return {
      passed: false,
      state: DataState.DATA_BOOTSTRAPPING,
      reason:
        "Bootstrap in progress — no candles fetched yet for any timeframe",
      excludedFromRanking: true,
      excludedFromActionable: true,
      timeframeReadiness,
    };
  }

  // ── All timeframes ready ─────────────────────────────────────────────────────
  if (allReady) {
    return {
      passed: true,
      state: DataState.DATA_READY,
      reason: "All timeframes ready",
      excludedFromRanking: false,
      excludedFromActionable: false,
      timeframeReadiness,
    };
  }

  // ── DATA_DEGRADED: was previously DATA_READY, now incomplete ─────────────────
  if (lastDataState === DataState.DATA_READY && !allReady) {
    const incomplete = buildIncompleteReason(
      tf15m,
      tf5m,
      tf1m,
      count15m,
      count5m,
      count1m,
    );
    return {
      passed: false,
      state: DataState.DATA_DEGRADED,
      reason: `Candle data degraded — ${incomplete}`,
      excludedFromRanking: false, // still ranked but capped
      excludedFromActionable: true,
      timeframeReadiness,
    };
  }

  // ── DATA_PARTIAL: at least one timeframe below minimum ───────────────────────
  const incomplete = buildIncompleteReason(
    tf15m,
    tf5m,
    tf1m,
    count15m,
    count5m,
    count1m,
  );
  const isBootstrapping = count15m < 3 && count5m < 5 && count1m < 2;

  if (isBootstrapping) {
    return {
      passed: false,
      state: DataState.DATA_BOOTSTRAPPING,
      reason: `Bootstrap incomplete — ${incomplete}`,
      excludedFromRanking: true,
      excludedFromActionable: true,
      timeframeReadiness,
    };
  }

  return {
    passed: false,
    state: DataState.DATA_PARTIAL,
    reason: `Missing candle data — ${incomplete}`,
    excludedFromRanking: true,
    excludedFromActionable: true,
    timeframeReadiness,
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function buildIncompleteReason(
  tf15m: boolean,
  tf5m: boolean,
  tf1m: boolean,
  count15m: number,
  count5m: number,
  count1m: number,
): string {
  const parts: string[] = [];
  if (!tf15m) parts.push(`15m context incomplete (${count15m}/${MIN_15M})`);
  if (!tf5m) parts.push(`5m setup incomplete (${count5m}/${MIN_5M})`);
  if (!tf1m) parts.push(`1m trigger incomplete (${count1m}/${MIN_1M})`);
  return parts.join(", ");
}

function buildStaleReason(ageMs: number, thresholdMs: number): string {
  const ageSec = Math.round(ageMs / 1000);
  const threshSec = Math.round(thresholdMs / 1000);
  return `Candle data stale (${ageSec}s since last update, threshold ${threshSec}s)`;
}

/**
 * Returns the tier-specific stale threshold in ms.
 * Exposed for use by computeReleaseRank in coefficients.ts.
 */
export function getStaleThresholdMs(tier: PriorityTier): number {
  return STALE_THRESHOLDS[tier];
}
