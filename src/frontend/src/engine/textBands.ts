/**
 * textBands.ts
 * Canonical text band helpers for D64 score interpretation.
 * All label/text generation must use these functions — no ad-hoc string
 * interpolation that could contradict numeric scores.
 */

import { RuntimeHealth, SymbolState } from "../types/d64";

// ─── EntryCoefficient ─────────────────────────────────────────────────────────

/**
 * Returns a short text label consistent with the EntryCoefficient score band.
 * Bands: 0-39 = weak, 40-59 = building, 60-69 = nearing readiness,
 *        70-79 = loaded/mature, 80-89 = armed/high-quality, 90+ = immediate trigger
 */
export function getEntryBandText(score: number): string {
  if (score >= 90) return "Immediate high-grade trigger — entry window open";
  if (score >= 80) return "Armed / high quality — awaiting 1m confirmation";
  if (score >= 70) return "Loaded / mature setup — trigger forming";
  if (score >= 60) return "Nearing readiness — compression maturing";
  if (score >= 40) return "Building — accumulation in early phase";
  return "Weak / not ready — no meaningful setup";
}

/**
 * Returns a short label (2-3 words) for use in compact UI surfaces.
 */
export function getEntryBandLabel(score: number): string {
  if (score >= 90) return "Trigger Ready";
  if (score >= 80) return "Armed";
  if (score >= 70) return "Loaded";
  if (score >= 60) return "Nearing Ready";
  if (score >= 40) return "Building";
  return "Not Ready";
}

// ─── OrderflowConfirm ─────────────────────────────────────────────────────────

/**
 * Returns text consistent with the orderflow score band.
 * Bands: 0-29 = adverse/reversing, 30-49 = weak/uncertain,
 *        50-64 = neutral to light confirm, 65-79 = confirming, 80+ = strongly confirming
 */
export function getOrderflowBandText(score: number): string {
  if (score >= 80) return "Strongly confirming — aggressive buy-side flow";
  if (score >= 65) return "Confirming — buy-side flow supporting the move";
  if (score >= 50) return "Neutral to light confirm — flow not opposing";
  if (score >= 30) return "Weak / uncertain — flow unclear or mixed";
  return "Adverse / reversing — sell-side flow dominant";
}

/**
 * Returns a short label for compact UI use.
 */
export function getOrderflowBandLabel(score: number): string {
  if (score >= 80) return "Strong Confirm";
  if (score >= 65) return "Confirming";
  if (score >= 50) return "Neutral";
  if (score >= 30) return "Weak";
  return "Adverse";
}

// ─── Reliability ──────────────────────────────────────────────────────────────

/**
 * Map runtime health to the maximum allowed reliability score.
 * If runtime is degraded, reliability cannot be described as high
 * regardless of the raw computed value.
 */
export function capReliabilityByHealth(
  score: number,
  health: RuntimeHealth,
): number {
  switch (health) {
    case RuntimeHealth.HEALTHY:
      return score;
    case RuntimeHealth.MINOR_STALENESS:
      return Math.min(score, 79);
    case RuntimeHealth.DEGRADED:
      return Math.min(score, 59);
    case RuntimeHealth.UNSAFE:
      return Math.min(score, 39);
  }
}

/**
 * Returns text consistent with the reliability score AND runtime health.
 * The score is capped first, then the band is applied so text and number always match.
 */
export function getReliabilityBandText(
  score: number,
  health: RuntimeHealth,
): string {
  const capped = capReliabilityByHealth(score, health);

  let suffix = "";
  if (health === RuntimeHealth.UNSAFE) {
    suffix = " — runtime UNSAFE, entry blocked";
  } else if (health === RuntimeHealth.DEGRADED) {
    suffix = " — runtime degraded, confidence capped";
  } else if (health === RuntimeHealth.MINOR_STALENESS) {
    suffix = " — minor staleness, slight confidence reduction";
  }

  if (capped >= 80) return `High reliability — strong data quality${suffix}`;
  if (capped >= 60) return `Moderate reliability — data acceptable${suffix}`;
  if (capped >= 40) return `Low reliability — degraded data quality${suffix}`;
  return `Very low reliability — data unreliable${suffix}`;
}

/**
 * Short label version.
 */
export function getReliabilityBandLabel(
  score: number,
  health: RuntimeHealth,
): string {
  const capped = capReliabilityByHealth(score, health);
  if (capped >= 80) return "High";
  if (capped >= 60) return "Moderate";
  if (capped >= 40) return "Low";
  return "Very Low";
}

// ─── State Label ──────────────────────────────────────────────────────────────

/**
 * Returns a human-readable label for a SymbolState.
 * Must be kept in sync with the canonical 16-state ladder.
 */
export function getStateLabelText(state: SymbolState): string {
  switch (state) {
    case SymbolState.IDLE:
      return "Idle — no meaningful setup";
    case SymbolState.BUILDING:
      return "Building — early structure forming";
    case SymbolState.COMPRESSING:
      return "Compressing — pressure tightening";
    case SymbolState.ACCUMULATING:
      return "Accumulating — buy-side build forming";
    case SymbolState.LOADED:
      return "Loaded — setup mature, awaiting trigger";
    case SymbolState.ARMED:
      return "Armed — trigger environment active";
    case SymbolState.ENTRY_NOW:
      return "Entry Now — trigger firing";
    case SymbolState.IGNITION:
      return "Ignition — release has begun";
    case SymbolState.EXPANSION_ACTIVE:
      return "Expansion Active — healthy live move";
    case SymbolState.CONTINUATION_BUILD:
      return "Continuation Build — constructive pause / shelf";
    case SymbolState.SECONDARY_IGNITION:
      return "Secondary Ignition — second expansion leg";
    case SymbolState.BLOW_OFF_RISK:
      return "Blow-Off Risk — vertical extension, increase caution";
    case SymbolState.EXHAUST_RISK:
      return "Exhaust Risk — continuation trust weakening";
    case SymbolState.EXIT_PRESSURE:
      return "Exit Pressure — exit cluster building";
    case SymbolState.EXIT_NOW:
      return "Exit Now — release should be exited";
    case SymbolState.INVALIDATED:
      return "Invalidated — setup structure broken";
  }
}

/**
 * Short state tag for board/radar cells.
 */
export function getStateTag(state: SymbolState): string {
  switch (state) {
    case SymbolState.IDLE:
      return "IDLE";
    case SymbolState.BUILDING:
      return "BUILDING";
    case SymbolState.COMPRESSING:
      return "COMPRESSING";
    case SymbolState.ACCUMULATING:
      return "ACCUMULATING";
    case SymbolState.LOADED:
      return "LOADED";
    case SymbolState.ARMED:
      return "ARMED";
    case SymbolState.ENTRY_NOW:
      return "ENTRY NOW";
    case SymbolState.IGNITION:
      return "IGNITION";
    case SymbolState.EXPANSION_ACTIVE:
      return "EXPANDING";
    case SymbolState.CONTINUATION_BUILD:
      return "CONT BUILD";
    case SymbolState.SECONDARY_IGNITION:
      return "2ND LEG";
    case SymbolState.BLOW_OFF_RISK:
      return "BLOW-OFF";
    case SymbolState.EXHAUST_RISK:
      return "EXHAUSTED";
    case SymbolState.EXIT_PRESSURE:
      return "EXIT PRES";
    case SymbolState.EXIT_NOW:
      return "EXIT NOW";
    case SymbolState.INVALIDATED:
      return "INVALID";
  }
}

// ─── HoldCoefficient ─────────────────────────────────────────────────────────

/**
 * Returns the recommended post-entry action text based on hold and blow-off scores.
 */
export function getHoldActionText(
  holdCoeff: number,
  blowOffRisk: number,
): string {
  if (holdCoeff >= 80 && blowOffRisk < 50) {
    return "Hold aggressively — expansion strong, no blow-off risk";
  }
  if (holdCoeff >= 80) {
    return "Hold aggressively — expansion strong, monitor blow-off";
  }
  if (holdCoeff >= 65) {
    return "Hold — structure intact, continuation likely";
  }
  if (holdCoeff >= 50 && blowOffRisk < 60) {
    return "Monitor continuation — constructive but fragile";
  }
  if (holdCoeff >= 45 && blowOffRisk >= 60) {
    return "Monitor exhaustion — blow-off risk rising, stay alert";
  }
  return "Exit pressure building — hold quality insufficient";
}

// ─── ContinuationCoefficient ─────────────────────────────────────────────────

export function getContinuationBandText(score: number): string {
  if (score >= 75) return "Strong continuation build — second leg likely";
  if (score >= 60) return "Constructive continuation — shelf holding well";
  if (score >= 40) return "Fragile / uncertain — continuation not confirmed";
  return "Weak continuation — move may be dying";
}

// ─── ExitCluster ─────────────────────────────────────────────────────────────

export function getExitClusterText(
  clusterStrength: number,
  clusterSignals: string[],
): string {
  if (clusterStrength === 0) {
    return "No active exit signals — expansion intact";
  }
  const signalList = clusterSignals.join(", ");
  if (clusterStrength >= 5) {
    return `Critical exit cluster (${clusterStrength}/7): ${signalList}`;
  }
  if (clusterStrength >= 3) {
    return `Strong exit cluster (${clusterStrength}/7): ${signalList}`;
  }
  if (clusterStrength >= 2) {
    return `Exit signals forming (${clusterStrength}/7): ${signalList}`;
  }
  return `Single exit signal (${clusterStrength}/7): ${signalList}`;
}
