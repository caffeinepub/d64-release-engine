/**
 * State stabilization layer.
 * Prevents state flicker, enforces minimum hold windows, hysteresis,
 * confirmation windows, and transition cooldowns.
 *
 * PARABOLIC state has been removed from all stabilization logic.
 * Blow-off states (BLOW_OFF_RISK, EXHAUST_RISK) bypass stabilization for faster reaction.
 */

import type { SymbolData } from "../types/d64";
import { SymbolState } from "../types/d64";
import { getCached, setCached } from "./symbolCache";

// Minimum time a state must be held before it can change (ms)
const MIN_STATE_HOLD_MS = 3_000;

// Cooldown after any state transition (ms)
const TRANSITION_COOLDOWN_MS = 2_000;

// States that require 2 consecutive confirmations before committing
const CONFIRMATION_REQUIRED_STATES = new Set<SymbolState>([
  SymbolState.LOADED,
  SymbolState.ARMED,
  SymbolState.ENTRY_NOW,
]);

// Minimum hold for confirmed states before demotion is allowed (ms)
const CONFIRMED_STATE_HOLD_MS = 5_000;

// Anti-flicker window (ms) — if symbol oscillated between 2 states in this window, require 6s hold before demotion
const OSCILLATION_DETECT_WINDOW_MS = 5_000;
const OSCILLATION_DEMOTION_HOLD_MS = 6_000;

// Hysteresis thresholds aligned to corrected ladder order:
// BUILDING→ACCUMULATING→COMPRESSING→LOADED
// promote = threshold + 3pts hysteresis above the base band boundary
const HYSTERESIS_MAP: Partial<
  Record<SymbolState, { promote: number; demote: number }>
> = {
  [SymbolState.LOADED]: { promote: 73, demote: 65 },
  [SymbolState.ARMED]: { promote: 83, demote: 76 },
  [SymbolState.ENTRY_NOW]: { promote: 93, demote: 86 },
  [SymbolState.COMPRESSING]: { promote: 63, demote: 56 },
  [SymbolState.ACCUMULATING]: { promote: 53, demote: 46 },
  [SymbolState.BUILDING]: { promote: 43, demote: 36 },
};

// Track per-symbol pending confirmation counts
const pendingConfirmations = new Map<
  string,
  { state: SymbolState; count: number }
>();

// Track oscillation history
const oscillationHistory = new Map<
  string,
  { states: SymbolState[]; timestamps: number[] }
>();

/** Record a state visit for oscillation detection */
function recordStateVisit(
  symbol: string,
  state: SymbolState,
  now: number,
): void {
  const hist = oscillationHistory.get(symbol) ?? { states: [], timestamps: [] };
  hist.states.push(state);
  hist.timestamps.push(now);
  // Keep only recent entries within the oscillation detect window
  while (
    hist.timestamps.length > 0 &&
    now - hist.timestamps[0] > OSCILLATION_DETECT_WINDOW_MS * 2
  ) {
    hist.states.shift();
    hist.timestamps.shift();
  }
  oscillationHistory.set(symbol, hist);
}

/** Detect if symbol has been oscillating between the same 2 states */
function isOscillating(
  symbol: string,
  fromState: SymbolState,
  toState: SymbolState,
  now: number,
): boolean {
  const hist = oscillationHistory.get(symbol);
  if (!hist || hist.states.length < 3) return false;
  // Count transitions between fromState and toState within the detect window
  let transitions = 0;
  for (let i = 1; i < hist.states.length; i++) {
    const age = now - hist.timestamps[i];
    if (age > OSCILLATION_DETECT_WINDOW_MS) continue;
    const prev = hist.states[i - 1];
    const curr = hist.states[i];
    if (
      (prev === fromState && curr === toState) ||
      (prev === toState && curr === fromState)
    ) {
      transitions++;
    }
  }
  return transitions >= 2;
}

interface StabilizationInput {
  symbol: string;
  proposedState: SymbolState;
  entryCoeff: number;
  existingData: Partial<SymbolData>;
  now: number;
}

interface StabilizationResult {
  committedState: SymbolState;
  isNewStateCommitted: boolean;
}

/**
 * Run the stabilization pipeline for a proposed new state.
 * Returns the state that should actually be committed to the store.
 *
 * Blow-off states (BLOW_OFF_RISK, EXHAUST_RISK) and exit states bypass this
 * function entirely (handled in computeSymbolState). This function only sees
 * states that require stabilization.
 */
export function stabilizeState(input: StabilizationInput): StabilizationResult {
  const { symbol, proposedState, entryCoeff, existingData, now } = input;
  const cached = getCached(symbol);

  const currentState = existingData.state ?? SymbolState.IDLE;
  const stateHeldSince = existingData.stateHeldSinceMs ?? now;
  const cooldownUntil = existingData.transitionCooldownUntilMs ?? 0;
  const timeInCurrentState = now - stateHeldSince;

  // No change — nothing to evaluate
  if (proposedState === currentState) {
    return { committedState: currentState, isNewStateCommitted: false };
  }

  // --- Transition cooldown check ---
  if (now < cooldownUntil) {
    return { committedState: currentState, isNewStateCommitted: false };
  }

  // --- Minimum hold check ---
  if (timeInCurrentState < MIN_STATE_HOLD_MS) {
    return { committedState: currentState, isNewStateCommitted: false };
  }

  // --- Anti-flicker / oscillation check ---
  if (isOscillating(symbol, currentState, proposedState, now)) {
    if (timeInCurrentState < OSCILLATION_DEMOTION_HOLD_MS) {
      return { committedState: currentState, isNewStateCommitted: false };
    }
  }

  // --- Hysteresis check for promotions/demotions ---
  const hysteresis = HYSTERESIS_MAP[proposedState];
  if (hysteresis) {
    const isPromotion = isStateHigher(proposedState, currentState);
    const threshold = isPromotion ? hysteresis.promote : hysteresis.demote;
    if (isPromotion && entryCoeff < threshold) {
      return { committedState: currentState, isNewStateCommitted: false };
    }
    if (!isPromotion && entryCoeff >= threshold) {
      return { committedState: currentState, isNewStateCommitted: false };
    }
  }

  // --- Confirmation window for mature states ---
  // LOADED and ARMED require 2 confirmations; ENTRY_NOW requires 2 confirmations
  if (CONFIRMATION_REQUIRED_STATES.has(proposedState)) {
    const pending = pendingConfirmations.get(symbol);
    if (!pending || pending.state !== proposedState) {
      // First time seeing this proposed state — start confirmation countdown
      pendingConfirmations.set(symbol, { state: proposedState, count: 1 });
      return { committedState: currentState, isNewStateCommitted: false };
    }
    if (pending.count < 2) {
      // Need one more confirmation poll
      pendingConfirmations.set(symbol, {
        state: proposedState,
        count: pending.count + 1,
      });
      return { committedState: currentState, isNewStateCommitted: false };
    }
    // 2+ confirmations seen — allow transition
    pendingConfirmations.delete(symbol);
  } else {
    // Clear pending if proposed state changed
    const pending = pendingConfirmations.get(symbol);
    if (pending && pending.state !== proposedState) {
      pendingConfirmations.delete(symbol);
    }
  }

  // --- Confirmed hold check (stable states should not demote quickly) ---
  const wasConfirmedAt = existingData.stateConfirmedAt ?? 0;
  if (wasConfirmedAt > 0 && CONFIRMATION_REQUIRED_STATES.has(currentState)) {
    const confirmedHeld = now - wasConfirmedAt;
    if (confirmedHeld < CONFIRMED_STATE_HOLD_MS) {
      return { committedState: currentState, isNewStateCommitted: false };
    }
  }

  // --- All checks passed — commit the transition ---
  recordStateVisit(symbol, proposedState, now);
  setCached(symbol, {
    stateHeldSinceMs: now,
    stateConfirmedAt: CONFIRMATION_REQUIRED_STATES.has(proposedState)
      ? now
      : (cached.stateConfirmedAt ?? 0),
    transitionCooldownUntilMs: now + TRANSITION_COOLDOWN_MS,
  });

  return { committedState: proposedState, isNewStateCommitted: true };
}

/**
 * Ordinal rank for states — used to determine promotion vs demotion direction.
 * PARABOLIC removed. Canonical 16-state ladder only.
 */
// State rank reflects the canonical release-cycle ladder:
// BUILDING → ACCUMULATING → COMPRESSING → LOADED → ARMED → ENTRY_NOW → IGNITION → EXPANSION_ACTIVE …
// ACCUMULATING (rank 2) < COMPRESSING (rank 3) < LOADED (rank 4) mirrors the maturity progression.
const STATE_RANK: Partial<Record<SymbolState, number>> = {
  [SymbolState.IDLE]: 0,
  [SymbolState.BUILDING]: 1,
  [SymbolState.ACCUMULATING]: 2,
  [SymbolState.COMPRESSING]: 3,
  [SymbolState.LOADED]: 4,
  [SymbolState.ARMED]: 5,
  [SymbolState.ENTRY_NOW]: 6,
  [SymbolState.IGNITION]: 7,
  [SymbolState.EXPANSION_ACTIVE]: 8,
  [SymbolState.CONTINUATION_BUILD]: 8,
  [SymbolState.SECONDARY_IGNITION]: 9,
  [SymbolState.BLOW_OFF_RISK]: 10,
  [SymbolState.EXHAUST_RISK]: 7,
  [SymbolState.EXIT_PRESSURE]: 6,
  [SymbolState.EXIT_NOW]: 5,
  [SymbolState.INVALIDATED]: 0,
};

function isStateHigher(a: SymbolState, b: SymbolState): boolean {
  return (STATE_RANK[a] ?? 0) > (STATE_RANK[b] ?? 0);
}

/** Clear stabilization data for a symbol (used on reset) */
export function clearStabilizationData(symbol: string): void {
  pendingConfirmations.delete(symbol);
  oscillationHistory.delete(symbol);
}
