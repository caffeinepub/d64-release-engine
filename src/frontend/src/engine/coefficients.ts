import type {
  Candle,
  EntryComponents,
  ExitComponents,
  HoldComponents,
  ReleaseRankInputs,
  ReleaseRankResult,
} from "../types/d64";
import { DataState, DivergenceState, FlowState } from "../types/d64";

function clamp(v: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, v));
}

function avgClose(candles: Candle[]): number {
  if (!candles.length) return 0;
  return candles.reduce((s, c) => s + c.close, 0) / candles.length;
}

function computeATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const trs = candles.slice(-period).map((c, i, arr) => {
    if (i === 0) return c.high - c.low;
    const prev = arr[i - 1];
    return Math.max(
      c.high - c.low,
      Math.abs(c.high - prev.close),
      Math.abs(c.low - prev.close),
    );
  });
  return trs.reduce((s, v) => s + v, 0) / trs.length;
}

function flowToScore(flow: FlowState): number {
  switch (flow) {
    case FlowState.FLOW_CONFIRMS:
      return 90;
    case FlowState.FLOW_NEUTRAL:
      return 60;
    case FlowState.FLOW_WEAKENS:
      return 30;
    case FlowState.FLOW_EXHAUSTS:
      return 10;
    case FlowState.FLOW_REVERSING:
      return 0;
  }
}

function reliabilityScore(c15: Candle[], c5: Candle[], c1: Candle[]): number {
  let score = 100;
  if (c15.length < 10) score -= 20;
  if (c5.length < 10) score -= 20;
  if (c1.length < 10) score -= 20;
  if (c15.length === 0) return 20;
  if (c5.length === 0) return 20;
  if (c1.length === 0) return 20;
  return clamp(score);
}

export function computeEntryCoefficient(
  candles15m: Candle[],
  candles5m: Candle[],
  candles1m: Candle[],
  flowState: FlowState,
  divergenceState: DivergenceState,
): EntryComponents {
  // context15m
  let context15m = 50;
  if (candles15m.length >= 5) {
    const last3 = candles15m.slice(-3);
    const avg = avgClose(candles15m.slice(-15));
    const bullCount = last3.filter((c) => c.close > avg).length;
    context15m =
      bullCount === 3 ? 80 : bullCount === 2 ? 65 : bullCount === 1 ? 50 : 35;
  }

  // accumulation5m
  let accumulation5m = 40;
  if (candles5m.length >= 10) {
    const last10 = candles5m.slice(-10);
    const avgVol = last10.reduce((s, c) => s + c.volume, 0) / 10;
    const recentVol = candles5m.slice(-3).reduce((s, c) => s + c.volume, 0) / 3;
    const bodyRatios = last10.map(
      (c) => Math.abs(c.close - c.open) / (c.high - c.low || 1),
    );
    const avgBody = bodyRatios.reduce((s, v) => s + v, 0) / bodyRatios.length;
    const lowWickScore = last10.filter(
      (c) =>
        c.close > c.open && (c.open - c.low) / (c.high - c.low || 1) < 0.25,
    ).length;
    accumulation5m = clamp(
      (recentVol > avgVol * 1.2 ? 20 : recentVol > avgVol ? 10 : 0) +
        avgBody * 40 +
        lowWickScore * 4 +
        20,
    );
  }

  // compression5m
  let compression5m = 40;
  if (candles5m.length >= 10) {
    const atr = computeATR(candles5m);
    const last5 = candles5m.slice(-5);
    const range =
      Math.max(...last5.map((c) => c.high)) -
      Math.min(...last5.map((c) => c.low));
    if (atr > 0) {
      const ratio = range / atr;
      compression5m =
        ratio < 0.5 ? 85 : ratio < 0.75 ? 70 : ratio < 1.0 ? 55 : 35;
    }
  }

  // trigger1m
  let trigger1m = 30;
  if (candles1m.length >= 5) {
    const last3 = candles1m.slice(-3);
    const avgVol1m =
      candles1m.slice(-10).reduce((s, c) => s + c.volume, 0) / 10;
    const prevHigh = candles1m
      .slice(-6, -3)
      .reduce((m, c) => Math.max(m, c.high), 0);
    const bodies = last3.map(
      (c) => Math.abs(c.close - c.open) / (c.high - c.low || 1),
    );
    const avgBody = bodies.reduce((s, v) => s + v, 0) / bodies.length;
    const volOk = last3[2]?.volume > avgVol1m * 1.1;
    const breakout = last3[2]?.close > prevHigh;
    trigger1m = clamp(avgBody * 50 + (volOk ? 20 : 0) + (breakout ? 25 : 0));
  }

  // orderflowConfirm
  const orderflowConfirm = flowToScore(flowState);

  // bullishDivergence
  let bullishDivergence: number;
  switch (divergenceState) {
    case DivergenceState.BULLISH_STRONG:
      bullishDivergence = 100;
      break;
    case DivergenceState.BULLISH_MEDIUM:
      bullishDivergence = 70;
      break;
    case DivergenceState.BULLISH_WEAK:
      bullishDivergence = 40;
      break;
    case DivergenceState.NONE:
      bullishDivergence = 50;
      break;
    case DivergenceState.BEARISH_WEAK:
      bullishDivergence = 20;
      break;
    case DivergenceState.BEARISH_MEDIUM:
      bullishDivergence = 10;
      break;
    case DivergenceState.BEARISH_STRONG:
      bullishDivergence = 0;
      break;
  }

  // moveWorthTrading
  let moveWorthTrading = 40;
  if (candles15m.length >= 10) {
    const atr15 = computeATR(candles15m);
    const price = candles15m[candles15m.length - 1]?.close || 1;
    const atrPct = atr15 / price;
    moveWorthTrading = atrPct > 0.003 ? 80 : atrPct > 0.002 ? 60 : 40;
  }

  // invalidationClarity
  let invalidationClarity = 50;
  if (candles15m.length >= 10) {
    const last15 = candles15m.slice(-15);
    const swingLow = Math.min(...last15.map((c) => c.low));
    const currentPrice = last15[last15.length - 1]?.close || 1;
    const dist = (currentPrice - swingLow) / currentPrice;
    invalidationClarity = dist > 0 && dist < 0.02 ? 80 : dist < 0.04 ? 60 : 50;
  }

  // reliability
  const reliability = reliabilityScore(candles15m, candles5m, candles1m);

  // blockerPenalty
  let blockerPenalty = 0;
  if (
    flowState === FlowState.FLOW_REVERSING ||
    divergenceState === DivergenceState.BEARISH_STRONG
  ) {
    blockerPenalty = 20;
  } else if (
    flowState === FlowState.FLOW_EXHAUSTS &&
    (divergenceState === DivergenceState.BEARISH_MEDIUM ||
      divergenceState === DivergenceState.BEARISH_WEAK)
  ) {
    blockerPenalty = 15;
  }

  const total = clamp(
    0.15 * context15m +
      0.18 * accumulation5m +
      0.15 * compression5m +
      0.18 * trigger1m +
      0.12 * orderflowConfirm +
      0.08 * bullishDivergence +
      0.08 * moveWorthTrading +
      0.06 * invalidationClarity +
      0.1 * reliability -
      blockerPenalty,
  );

  return {
    context15m: clamp(context15m),
    accumulation5m: clamp(accumulation5m),
    compression5m: clamp(compression5m),
    trigger1m: clamp(trigger1m),
    orderflowConfirm: clamp(orderflowConfirm),
    bullishDivergence: clamp(bullishDivergence),
    moveWorthTrading: clamp(moveWorthTrading),
    invalidationClarity: clamp(invalidationClarity),
    reliability: clamp(reliability),
    blockerPenalty,
    total,
  };
}

export function computeHoldCoefficient(
  candles5m: Candle[],
  candles1m: Candle[],
  flowState: FlowState,
  divergenceState: DivergenceState,
  entryPrice: number,
): HoldComponents {
  const currentPrice = candles1m.length
    ? candles1m[candles1m.length - 1].close
    : entryPrice;
  const moveSize = currentPrice - entryPrice;
  const movePct = entryPrice > 0 ? moveSize / entryPrice : 0;

  // expansionHealth
  let expansionHealth = 40;
  if (movePct > 0.01) expansionHealth = 90;
  else if (movePct > 0.005) expansionHealth = 75;
  else if (movePct > 0) expansionHealth = 60;
  else if (movePct > -0.005) expansionHealth = 40;
  else expansionHealth = 20;

  // orderflowPersistence
  const orderflowPersistence = flowToScore(flowState);

  // structureIntegrity5m
  let structureIntegrity5m = 50;
  if (candles5m.length >= 6) {
    const prior = candles5m.slice(-6, -3);
    const recent = candles5m.slice(-3);
    const priorHigh = Math.max(...prior.map((c) => c.high));
    const priorLow = Math.min(...prior.map((c) => c.low));
    const recentHigh = Math.max(...recent.map((c) => c.high));
    const recentLow = Math.min(...recent.map((c) => c.low));
    const hh = recentHigh > priorHigh;
    const hl = recentLow > priorLow;
    structureIntegrity5m = hh && hl ? 85 : hh || hl ? 65 : 35;
  }

  // pullbackQuality
  let pullbackQuality = 50;
  if (candles1m.length >= 5 && moveSize > 0) {
    const peak = Math.max(...candles1m.map((c) => c.high));
    const retrace = (peak - currentPrice) / (peak - entryPrice || 1);
    pullbackQuality = retrace < 0.38 ? 80 : retrace < 0.5 ? 60 : 30;
  }

  // volumeContinuation
  let volumeContinuation = 50;
  if (candles1m.length >= 10) {
    const avg10 = candles1m.slice(-10).reduce((s, c) => s + c.volume, 0) / 10;
    const last3avg = candles1m.slice(-3).reduce((s, c) => s + c.volume, 0) / 3;
    volumeContinuation =
      last3avg > avg10 * 1.2 ? 80 : last3avg < avg10 * 0.8 ? 40 : 60;
  }

  // recovery1m
  let recovery1m = 40;
  if (candles1m.length >= 3) {
    const c = candles1m[candles1m.length - 1];
    const prev = candles1m[candles1m.length - 2];
    const pullSize = prev.close - c.open;
    const recovered = c.close - c.open;
    recovery1m = pullSize > 0 && recovered / pullSize > 0.5 ? 80 : 40;
  }

  // reliability
  const reliability = reliabilityScore([], candles5m, candles1m);

  // trendPersistence15m — approximated from candles5m trend since 15m not passed here
  let trendPersistence15m = 60;
  if (candles5m.length >= 10) {
    const avg = avgClose(candles5m.slice(-10));
    const recent = avgClose(candles5m.slice(-3));
    trendPersistence15m = recent > avg ? 80 : 40;
  }

  // exhaustionPenalty (simplified)
  let exhaustionPenalty = 0;
  if (
    flowState === FlowState.FLOW_EXHAUSTS ||
    flowState === FlowState.FLOW_REVERSING
  ) {
    exhaustionPenalty = 35;
  } else if (
    flowState === FlowState.FLOW_WEAKENS &&
    (divergenceState === DivergenceState.BEARISH_MEDIUM ||
      divergenceState === DivergenceState.BEARISH_STRONG)
  ) {
    exhaustionPenalty = 20;
  }

  // bearishDivergencePenalty
  let bearishDivergencePenalty = 0;
  switch (divergenceState) {
    case DivergenceState.BEARISH_STRONG:
      bearishDivergencePenalty = 30;
      break;
    case DivergenceState.BEARISH_MEDIUM:
      bearishDivergencePenalty = 20;
      break;
    case DivergenceState.BEARISH_WEAK:
      bearishDivergencePenalty = 10;
      break;
    default:
      bearishDivergencePenalty = 0;
  }

  const total = clamp(
    0.22 * expansionHealth +
      0.18 * orderflowPersistence +
      0.14 * structureIntegrity5m +
      0.12 * pullbackQuality +
      0.1 * volumeContinuation +
      0.1 * recovery1m +
      0.08 * reliability +
      0.06 * trendPersistence15m -
      0.1 * exhaustionPenalty * 10 -
      0.1 * bearishDivergencePenalty * (10 / 3),
  );

  return {
    expansionHealth: clamp(expansionHealth),
    orderflowPersistence: clamp(orderflowPersistence),
    structureIntegrity5m: clamp(structureIntegrity5m),
    pullbackQuality: clamp(pullbackQuality),
    volumeContinuation: clamp(volumeContinuation),
    recovery1m: clamp(recovery1m),
    reliability: clamp(reliability),
    trendPersistence15m: clamp(trendPersistence15m),
    exhaustionPenalty,
    bearishDivergencePenalty,
    total,
  };
}

// ─── Standalone BlowOffRisk Model ────────────────────────────────────────────

/**
 * Compute independent BlowOffRisk (0–100) for a symbol.
 *
 * Four signals:
 *  1. vertical_candles_streak   — consecutive bullish candles with large bodies
 *  2. extension_ATR_multiple    — price extension from local swing low in ATR units
 *  3. wick_rejection_ratio      — upper wick as fraction of candle range (rejection signal)
 *  4. divergence_near_highs_weight — bearish divergence penalty when price at highs
 *
 * High blowOffRisk does NOT force exit.
 * It raises exit sensitivity — requires a stronger cluster before exiting.
 */
export function computeBlowOffRisk(
  candles1m: Candle[],
  candles15m: Candle[],
  divergenceState: DivergenceState,
): number {
  if (candles1m.length < 3) return 20;

  // Signal 1: vertical candles streak — count consecutive bullish strong-body candles
  let streak = 0;
  for (let i = candles1m.length - 1; i >= 0 && streak < 10; i--) {
    const c = candles1m[i];
    const range = c.high - c.low;
    const body = Math.abs(c.close - c.open);
    const bodyRatio = range > 0 ? body / range : 0;
    const bullish = c.close > c.open;
    if (bullish && bodyRatio > 0.5) streak++;
    else break;
  }
  const streakScore = clamp(streak * 12); // 4 consecutive = 48, 6 = 72

  // Signal 2: extension ATR multiple from local swing low (15m for stability)
  let extensionScore = 0;
  if (candles15m.length >= 5) {
    const atr15 = computeATR(candles15m);
    const swingLow = Math.min(...candles15m.slice(-15).map((c) => c.low));
    const currentPx =
      candles1m.length > 0
        ? candles1m[candles1m.length - 1].close
        : candles15m[candles15m.length - 1].close;
    const moveFromBase = currentPx - swingLow;
    const atrMultiple = atr15 > 0 ? moveFromBase / atr15 : 0;
    // 0–2 ATRs = 0 score; 2–4 ATRs linear to 60; >4 ATRs capped at 100
    extensionScore = clamp(Math.max(0, (atrMultiple - 2) * 30));
  }

  // Signal 3: wick rejection ratio — upper wick / range on most recent candle
  let wickScore = 0;
  if (candles1m.length >= 1) {
    const last = candles1m[candles1m.length - 1];
    const range = last.high - last.low;
    const upperWick = last.high - Math.max(last.open, last.close);
    const wickRatio = range > 0 ? upperWick / range : 0;
    // >40% upper wick is rejection; >60% is strong rejection
    wickScore =
      wickRatio > 0.6 ? 80 : wickRatio > 0.4 ? 50 : wickRatio > 0.25 ? 25 : 0;
  }

  // Signal 4: divergence near highs — bearish divergence when price is extended
  let divergenceNearHighsScore = 0;
  switch (divergenceState) {
    case DivergenceState.BEARISH_STRONG:
      divergenceNearHighsScore = 90;
      break;
    case DivergenceState.BEARISH_MEDIUM:
      divergenceNearHighsScore = 55;
      break;
    case DivergenceState.BEARISH_WEAK:
      divergenceNearHighsScore = 20;
      break;
    default:
      divergenceNearHighsScore = 0;
  }

  // Weighted composite — extension and streak are primary drivers
  return clamp(
    0.3 * streakScore +
      0.35 * extensionScore +
      0.2 * wickScore +
      0.15 * divergenceNearHighsScore,
  );
}

// ─── Exit Cluster Logic ───────────────────────────────────────────────────────

/**
 * Evaluates the 7 canonical exit cluster signals.
 * Returns the count (0-7) and names of active signals.
 *
 * Signal definitions:
 * 1. bearish_divergence     — bearishDivergenceRisk >= 60
 * 2. flow_weakening         — flowWeakeningRisk >= 60
 * 3. no_continuation        — failureToContinueRisk >= 60
 * 4. trigger_failure_1m     — triggerFailureRisk1m >= 60
 * 5. structure_damage_5m    — structureDamage5m >= 60
 * 6. blow_off_failure       — blowOffRisk >= 60
 * 7. low_reliability        — reliabilityRisk >= 50
 */
function evaluateExitCluster(
  bearishDivergenceRisk: number,
  flowWeakeningRisk: number,
  failureToContinueRisk: number,
  triggerFailureRisk1m: number,
  structureDamage5m: number,
  blowOffRisk: number,
  reliabilityRisk: number,
): { clusterStrength: number; clusterSignals: string[] } {
  const signals: string[] = [];

  if (bearishDivergenceRisk >= 60) signals.push("bearish_divergence");
  if (flowWeakeningRisk >= 60) signals.push("flow_weakening");
  if (failureToContinueRisk >= 60) signals.push("no_continuation_progress");
  if (triggerFailureRisk1m >= 60) signals.push("trigger_failure_1m");
  if (structureDamage5m >= 60) signals.push("structure_damage_5m");
  if (blowOffRisk >= 60) signals.push("blow_off_failure");
  if (reliabilityRisk >= 50) signals.push("low_reliability");

  return { clusterStrength: signals.length, clusterSignals: signals };
}

export function computeExitCoefficient(
  candles5m: Candle[],
  candles1m: Candle[],
  flowState: FlowState,
  divergenceState: DivergenceState,
  entryPrice: number,
  candles15m: Candle[] = [],
): ExitComponents {
  // bearishDivergenceRisk
  let bearishDivergenceRisk: number;
  switch (divergenceState) {
    case DivergenceState.BEARISH_STRONG:
      bearishDivergenceRisk = 90;
      break;
    case DivergenceState.BEARISH_MEDIUM:
      bearishDivergenceRisk = 60;
      break;
    case DivergenceState.BEARISH_WEAK:
      bearishDivergenceRisk = 30;
      break;
    default:
      bearishDivergenceRisk = 0;
  }

  // flowWeakeningRisk
  let flowWeakeningRisk: number;
  switch (flowState) {
    case FlowState.FLOW_EXHAUSTS:
      flowWeakeningRisk = 90;
      break;
    case FlowState.FLOW_REVERSING:
      flowWeakeningRisk = 90;
      break;
    case FlowState.FLOW_WEAKENS:
      flowWeakeningRisk = 60;
      break;
    case FlowState.FLOW_NEUTRAL:
      flowWeakeningRisk = 20;
      break;
    case FlowState.FLOW_CONFIRMS:
      flowWeakeningRisk = 0;
      break;
  }

  // failureToContinueRisk
  let failureToContinueRisk = 10;
  if (candles1m.length >= 2) {
    const last = candles1m[candles1m.length - 1];
    const prev = candles1m[candles1m.length - 2];
    const lastRed = last.close < last.open;
    const prevRed = prev.close < prev.open;
    failureToContinueRisk = lastRed && prevRed ? 70 : lastRed ? 40 : 10;
  }

  // triggerFailureRisk1m
  let triggerFailureRisk1m = 10;
  if (candles1m.length >= 5) {
    const supports = candles1m.slice(-5, -1).map((c) => c.low);
    const supportLevel = Math.min(...supports);
    const last = candles1m[candles1m.length - 1];
    if (last.close < supportLevel) triggerFailureRisk1m = 70;
    else if (last.low < supportLevel && last.close > supportLevel)
      triggerFailureRisk1m = 30;
    else triggerFailureRisk1m = 10;
  }

  // structureDamage5m
  let structureDamage5m = 10;
  if (candles5m.length >= 4) {
    const prevHigh = candles5m[candles5m.length - 2].high;
    const lastHigh = candles5m[candles5m.length - 1].high;
    if (lastHigh < prevHigh) structureDamage5m = 70;
    else if (lastHigh === prevHigh) structureDamage5m = 40;
    else structureDamage5m = 10;
  }

  // blowOffRisk — use standalone 4-signal model (vertical streak + ATR extension + wick + divergence)
  const blowOffRisk = computeBlowOffRisk(
    candles1m,
    candles15m,
    divergenceState,
  );

  // reliabilityRisk
  let reliabilityRisk = 10;
  const now = Date.now();
  const staleness = now - (candles1m[candles1m.length - 1]?.closeTime || now);
  if (staleness > 3000) reliabilityRisk = 60;
  else if (candles1m.length < 5 || candles5m.length < 5) reliabilityRisk = 40;

  // Below entry = elevated risk
  if (
    candles1m.length &&
    candles1m[candles1m.length - 1].close < entryPrice * 0.99
  ) {
    reliabilityRisk = Math.max(reliabilityRisk, 50);
  }

  // ── Cluster evaluation ──────────────────────────────────────────────────────
  const { clusterStrength, clusterSignals } = evaluateExitCluster(
    bearishDivergenceRisk,
    flowWeakeningRisk,
    failureToContinueRisk,
    triggerFailureRisk1m,
    structureDamage5m,
    blowOffRisk,
    reliabilityRisk,
  );

  // Raw score using weighted formula
  const rawScore = clamp(
    0.22 * bearishDivergenceRisk +
      0.18 * flowWeakeningRisk +
      0.16 * failureToContinueRisk +
      0.14 * triggerFailureRisk1m +
      0.12 * structureDamage5m +
      0.08 * blowOffRisk +
      0.1 * reliabilityRisk,
  );

  // Cluster-weighted final score: rewards multi-signal clusters
  // Single signals are discounted; strong clusters are amplified
  const clusterMultiplier = 0.7 + 0.3 * (clusterStrength / 7);
  const total = clamp(rawScore * clusterMultiplier);

  return {
    bearishDivergenceRisk: clamp(bearishDivergenceRisk),
    flowWeakeningRisk: clamp(flowWeakeningRisk),
    failureToContinueRisk: clamp(failureToContinueRisk),
    triggerFailureRisk1m: clamp(triggerFailureRisk1m),
    structureDamage5m: clamp(structureDamage5m),
    blowOffRisk: clamp(blowOffRisk),
    reliabilityRisk: clamp(reliabilityRisk),
    total,
    clusterStrength,
    clusterSignals,
  };
}

// ─── Release Rank ────────────────────────────────────────────────────────────

/**
 * Compute the composite ReleaseRank score (0–100) for a symbol.
 *
 * Formula:
 *   ReleaseRank =
 *     0.18 * AsymmetryScore
 *   + 0.15 * AccumulationQuality
 *   + 0.14 * CompressionQuality
 *   + 0.12 * TriggerProximity
 *   + 0.11 * MoveWorthTradingScore
 *   + 0.10 * ContinuationPotential
 *   + 0.08 * RoomToExpand
 *   + 0.06 * NotTooLateScore
 *   + 0.04 * NotTooSpentScore
 *   + 0.02 * ReliabilityCap
 *
 * Weights sum to 1.0. DataState gates cap or zero the final score.
 *
 * @param entryResult  - pre-computed EntryComponents for this symbol
 * @param exitResult   - pre-computed ExitComponents (NotTooSpentScore uses exitCoeff)
 * @param continuationTotal - ContinuationCoefficient total (0–100)
 * @param candles15m   - 15m candle array (used for resistance/room-to-expand)
 * @param candles5m    - 5m candle array
 * @param candles1m    - 1m candle array
 * @param dataState    - current DataState for the symbol (gate enforcement)
 * @param lastDataState - previous DataState (DATA_DEGRADED detection)
 * @param lastPollAt   - epoch-ms of last successful poll (stale detection)
 * @param staleAfterMs - tier-specific stale threshold in ms
 */
export function computeReleaseRank(
  entryResult: EntryComponents,
  exitResult: ExitComponents,
  continuationTotal: number,
  candles15m: Candle[],
  candles5m: Candle[],
  candles1m: Candle[],
  dataState: DataState,
  _lastDataState: DataState | undefined,
  lastPollAt: number,
  staleAfterMs: number,
): ReleaseRankResult {
  // ── DATA_BOOTSTRAPPING: full exclusion ──────────────────────────────────────
  if (dataState === DataState.DATA_BOOTSTRAPPING) {
    const inputs = buildZeroInputs();
    return {
      score: 0,
      inputs,
      cappedBy: "DATA_BOOTSTRAPPING — excluded from ranking",
    };
  }

  // ── Derive individual factor inputs ─────────────────────────────────────────

  // AsymmetryScore: upside room vs local range
  let asymmetryScore = 50;
  if (candles15m.length >= 5 && candles5m.length >= 5) {
    const highs15m = candles15m.slice(-15).map((c) => c.high);
    const lows15m = candles15m.slice(-15).map((c) => c.low);
    const rangeHigh = Math.max(...highs15m);
    const rangeLow = Math.min(...lows15m);
    const rangeWidth = rangeHigh - rangeLow;
    const currentPrice =
      candles1m.length > 0
        ? candles1m[candles1m.length - 1].close
        : candles5m[candles5m.length - 1].close;
    const upsideRoom = rangeHigh - currentPrice;
    asymmetryScore =
      rangeWidth > 0 ? clamp((upsideRoom / rangeWidth) * 100) : 50;
  }

  // AccumulationQuality: directly from entryResult.accumulation5m
  const accumulationQuality = clamp(entryResult.accumulation5m);

  // CompressionQuality: directly from entryResult.compression5m
  const compressionQuality = clamp(entryResult.compression5m);

  // TriggerProximity: directly from entryResult.trigger1m
  const triggerProximity = clamp(entryResult.trigger1m);

  // MoveWorthTradingScore: from entryResult.moveWorthTrading (already 0–100)
  const moveWorthTradingScore = clamp(entryResult.moveWorthTrading);

  // ContinuationPotential: continuationTotal if available, else from structureQuality
  const continuationPotential =
    continuationTotal > 0
      ? clamp(continuationTotal)
      : clamp(entryResult.accumulation5m * 0.5 + entryResult.context15m * 0.5);

  // RoomToExpand: distance from current price to recent high as % of price
  let roomToExpand = 50;
  if (candles15m.length >= 5) {
    const price =
      candles1m.length > 0
        ? candles1m[candles1m.length - 1].close
        : candles5m.length > 0
          ? candles5m[candles5m.length - 1].close
          : candles15m[candles15m.length - 1].close;
    const recentHigh = Math.max(...candles15m.slice(-15).map((c) => c.high));
    const distPct = price > 0 ? ((recentHigh - price) / price) * 100 : 0;
    // 0% away = 100 room, >8% = capped at 100, below price = 0
    roomToExpand = clamp(distPct >= 0 ? Math.min(100, distPct * 12.5) : 0);
  }

  // NotTooLateScore: penalise symbols far into a move (using entryResult ATR context)
  // Approximated: context15m as a proxy for how early/late we are
  // High context15m (bullish) but also checking we haven't already extended
  const atf = candles15m.length >= 10 ? computeATR(candles15m) : 0;
  let latenessPenalty = 0;
  if (atf > 0 && candles15m.length >= 5) {
    const swingLow = Math.min(...candles15m.slice(-15).map((c) => c.low));
    const currentPx =
      candles1m.length > 0
        ? candles1m[candles1m.length - 1].close
        : candles15m[candles15m.length - 1].close;
    const moveFromBase = currentPx - swingLow;
    const movesFromBase = atf > 0 ? moveFromBase / atf : 0;
    // >4 ATRs from base = very late; 0–2 = early/timely
    latenessPenalty = clamp(Math.max(0, (movesFromBase - 2) * 25));
  }
  const notTooLateScore = clamp(100 - latenessPenalty);

  // NotTooSpentScore: inverse of exit pressure — lower exitCoeff = more upside
  const notTooSpentScore = clamp(100 - exitResult.total);

  // ReliabilityCap: from entryResult.reliability
  const reliabilityCap = clamp(entryResult.reliability);

  const inputs: ReleaseRankInputs = {
    asymmetryScore,
    accumulationQuality,
    compressionQuality,
    triggerProximity,
    moveWorthTradingScore,
    continuationPotential,
    roomToExpand,
    notTooLateScore,
    notTooSpentScore,
    reliability: reliabilityCap,
    dataStatePenalty: 0,
  };

  // ── Compute raw formula score ────────────────────────────────────────────────
  const raw = clamp(
    0.18 * asymmetryScore +
      0.15 * accumulationQuality +
      0.14 * compressionQuality +
      0.12 * triggerProximity +
      0.11 * moveWorthTradingScore +
      0.1 * continuationPotential +
      0.08 * roomToExpand +
      0.06 * notTooLateScore +
      0.04 * notTooSpentScore +
      0.02 * reliabilityCap,
  );

  // ── DataState caps ───────────────────────────────────────────────────────────

  if (dataState === DataState.DATA_PARTIAL) {
    const capped = Math.min(raw, 40);
    inputs.dataStatePenalty = raw > 40 ? (raw - 40) / 100 : 0;
    return {
      score: capped,
      inputs,
      cappedBy: "DATA_PARTIAL — incomplete candle data",
    };
  }

  if (dataState === DataState.DATA_DEGRADED) {
    const capped = Math.min(raw, 50);
    inputs.dataStatePenalty = raw > 50 ? (raw - 50) / 100 : 0;
    return {
      score: capped,
      inputs,
      cappedBy: "DATA_DEGRADED — candle data degraded",
    };
  }

  if (dataState === DataState.DATA_STALE) {
    const capped = Math.min(raw, 55);
    inputs.dataStatePenalty = raw > 55 ? (raw - 55) / 100 : 0;
    return {
      score: capped,
      inputs,
      cappedBy: "DATA_STALE — data older than tier threshold",
    };
  }

  // Check stale at runtime even if DataState is not yet updated
  const ageMs = lastPollAt > 0 ? Date.now() - lastPollAt : 0;
  if (ageMs > staleAfterMs) {
    const capped = Math.min(raw, 55);
    inputs.dataStatePenalty = raw > 55 ? (raw - 55) / 100 : 0;
    return {
      score: capped,
      inputs,
      cappedBy: "DATA_STALE — data older than tier threshold",
    };
  }

  // DATA_READY — no cap
  return { score: raw, inputs, cappedBy: null };
}

/** Build a zero-value inputs record (used for exclusion cases). */
function buildZeroInputs(): ReleaseRankInputs {
  return {
    asymmetryScore: 0,
    accumulationQuality: 0,
    compressionQuality: 0,
    triggerProximity: 0,
    moveWorthTradingScore: 0,
    continuationPotential: 0,
    roomToExpand: 0,
    notTooLateScore: 0,
    notTooSpentScore: 0,
    reliability: 0,
    dataStatePenalty: 1,
  };
}
