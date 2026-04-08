import type { Candle } from "../types/d64";
import {
  Action,
  DivergenceState,
  FlowState,
  PostEntryAction,
  SymbolState,
} from "../types/d64";
import type { SymbolData } from "../types/d64";
import { stabilizeState } from "./stateStabilizer";

interface StateResult {
  state: SymbolState;
  action: Action;
  postEntryAction: PostEntryAction | null;
  reason: string;
  blockerReason?: string;
  nextUnlock?: string;
  reversalLoaded?: boolean;
}

// ─── LOADED 2-Path Validation ─────────────────────────────────────────────────

interface LoadedPathInput {
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  reliability: number;
  reversalFlagActive: boolean;
}

interface LoadedPathResult {
  allowed: boolean;
  reversalLoaded: boolean;
  blockerReason?: string;
}

/**
 * LOADED 2-path discipline:
 * PATH A — classic: AccumScore>=65 AND CompressionScore>=50 AND Trigger1m>=55 AND OrderflowConfirm>=60 AND Reliability>=60
 * PATH B — reversal: AccumScore>=75 AND Trigger1m>=70 AND OrderflowConfirm>=75 AND reversalFlagActive===true
 *
 * If CompressionScore<50 and no reversal override → ACCUMULATING, not LOADED.
 */
function evaluateLoadedPath(input: LoadedPathInput): LoadedPathResult {
  const {
    accumulation5m,
    compression5m,
    trigger1m,
    orderflowConfirm,
    reliability,
    reversalFlagActive,
  } = input;

  // PATH A — classic accumulation/compression
  const pathA =
    accumulation5m >= 65 &&
    compression5m >= 50 &&
    trigger1m >= 55 &&
    orderflowConfirm >= 60 &&
    reliability >= 60;

  if (pathA) {
    return { allowed: true, reversalLoaded: false };
  }

  // PATH B — reversal ignition override (only if reversal logic is explicitly active)
  if (reversalFlagActive) {
    const pathB =
      accumulation5m >= 75 && trigger1m >= 70 && orderflowConfirm >= 75;

    if (pathB) {
      return { allowed: true, reversalLoaded: true };
    }
  }

  // Neither path met — produce a useful blocker reason
  if (compression5m < 50) {
    return {
      allowed: false,
      reversalLoaded: false,
      blockerReason: `Compression too weak (${Math.round(compression5m)}/50) — ACCUMULATING until compression matures`,
    };
  }

  if (accumulation5m < 65) {
    return {
      allowed: false,
      reversalLoaded: false,
      blockerReason: `Accumulation score too low (${Math.round(accumulation5m)}/65) — not yet mature`,
    };
  }

  if (trigger1m < 55) {
    return {
      allowed: false,
      reversalLoaded: false,
      blockerReason: `Trigger 1m insufficient (${Math.round(trigger1m)}/55) — awaiting trigger readiness`,
    };
  }

  if (orderflowConfirm < 60) {
    return {
      allowed: false,
      reversalLoaded: false,
      blockerReason: `Orderflow confirm too weak (${Math.round(orderflowConfirm)}/60) — buy-side flow not yet confirming`,
    };
  }

  if (reliability < 60) {
    return {
      allowed: false,
      reversalLoaded: false,
      blockerReason: `Reliability too low (${Math.round(reliability)}/60) — data quality insufficient`,
    };
  }

  return {
    allowed: false,
    reversalLoaded: false,
    blockerReason: "LOADED criteria not fully met — ACCUMULATING",
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isAdverseFlow(flow: FlowState): boolean {
  return flow === FlowState.FLOW_EXHAUSTS || flow === FlowState.FLOW_REVERSING;
}

function hasBearishDivergence(div: DivergenceState): boolean {
  return (
    div === DivergenceState.BEARISH_MEDIUM ||
    div === DivergenceState.BEARISH_STRONG
  );
}

function isIgnitionCandle(candles1m: Candle[]): boolean {
  if (candles1m.length < 2) return false;
  const last = candles1m[candles1m.length - 1];
  const prev = candles1m[candles1m.length - 2];

  const lastBody = Math.abs(last.close - last.open);
  const lastRange = last.high - last.low;
  const lastBodyRatio = lastRange > 0 ? lastBody / lastRange : 0;
  const lastBullish = last.close > last.open;

  // Path 1: single very strong candle — body > 75% of range AND volume spike
  const singleStrongIgnition =
    lastBullish &&
    lastBodyRatio > 0.75 &&
    lastRange > 0 &&
    last.volume > prev.volume * 1.5;

  // Path 2: two consecutive bullish candles each with strong bodies
  const prevBody = Math.abs(prev.close - prev.open);
  const prevRange = prev.high - prev.low;
  const prevBodyRatio = prevRange > 0 ? prevBody / prevRange : 0;
  const prevBullish = prev.close > prev.open;
  const consecutiveIgnition =
    lastBullish && prevBullish && lastBodyRatio > 0.6 && prevBodyRatio > 0.6;

  return singleStrongIgnition || consecutiveIgnition;
}

// ─── Exit gate with cluster discipline ───────────────────────────────────────

/**
 * EXIT_PRESSURE: ExitCoefficient >= 65 AND (ClusterStrength >= 2 OR runtime unsafe)
 * EXIT_NOW: ExitCoefficient >= 80 AND (ClusterStrength >= 3 OR runtime degraded/unsafe)
 *
 * BlowOffRisk sensitivity: when blowOffRisk >= 50, thresholds are raised by 7pts
 * so the engine requires stronger cluster convergence before exiting during a vertical move.
 */
function resolveExitAction(
  exitCoeff: number,
  clusterStrength: number,
  runtimeUnsafe: boolean,
  runtimeDegraded: boolean,
  blowOffRisk: number,
): PostEntryAction | null {
  // When blow-off risk is elevated, raise required thresholds — engine must be
  // MORE patient (requires stronger cluster) before exiting a strong vertical move.
  const blowOffSensitivity = blowOffRisk >= 50 ? 7 : 0;
  const exitNowThreshold = 80 + blowOffSensitivity; // 87 when blow-off
  const exitPressureThreshold = 65 + blowOffSensitivity; // 72 when blow-off

  if (
    exitCoeff >= exitNowThreshold &&
    (clusterStrength >= 3 || runtimeDegraded || runtimeUnsafe)
  ) {
    return PostEntryAction.EXIT_NOW;
  }
  if (
    exitCoeff >= exitPressureThreshold &&
    (clusterStrength >= 2 || runtimeUnsafe)
  ) {
    return PostEntryAction.EXIT_PRESSURE;
  }
  return null;
}

// ─── Raw state computation ────────────────────────────────────────────────────

/** Compute the raw (unstabilized) state proposal */
function computeRawState(
  entryCoeff: number,
  holdCoeff: number,
  exitCoeff: number,
  continuationCoeff: number,
  blowOffRisk: number,
  flowState: FlowState,
  divergenceState: DivergenceState,
  candles1m: Candle[],
  currentState: SymbolState,
  hasPosition: boolean,
  entryComponents: {
    accumulation5m: number;
    compression5m: number;
    trigger1m: number;
    orderflowConfirm: number;
    reliability: number;
  },
  clusterStrength: number,
  runtimeUnsafe: boolean,
  runtimeDegraded: boolean,
): StateResult {
  // ---- POST-ENTRY: HoldCoefficient + ExitCoefficient rule ----
  if (hasPosition) {
    // Check cluster-gated exit first (blow-off risk passed to adjust thresholds)
    const exitAction = resolveExitAction(
      exitCoeff,
      clusterStrength,
      runtimeUnsafe,
      runtimeDegraded,
      blowOffRisk,
    );

    if (
      exitAction === PostEntryAction.EXIT_NOW ||
      (holdCoeff < 50 && exitCoeff > 44)
    ) {
      return {
        state: SymbolState.EXIT_NOW,
        action: Action.IGNORE,
        postEntryAction: PostEntryAction.EXIT_NOW,
        reason: "Exit cluster confirmed — exhaustion signals aligned",
      };
    }

    if (exitAction === PostEntryAction.EXIT_PRESSURE) {
      return {
        state: SymbolState.EXIT_PRESSURE,
        action: Action.IGNORE,
        postEntryAction: PostEntryAction.EXIT_PRESSURE,
        reason: "Exit pressure building — tighten trailing SL",
      };
    }

    if (holdCoeff < 50) {
      return {
        state: SymbolState.EXHAUST_RISK,
        action: Action.IGNORE,
        postEntryAction: PostEntryAction.MONITOR_EXHAUSTION,
        reason: "Expansion health degraded — monitor for exit",
      };
    }

    // ── Secondary ignition from continuation build (check before CONTINUATION_BUILD entry) ──
    if (
      currentState === SymbolState.CONTINUATION_BUILD &&
      continuationCoeff >= 75 &&
      isIgnitionCandle(candles1m)
    ) {
      return {
        state: SymbolState.SECONDARY_IGNITION,
        action: Action.IGNORE,
        postEntryAction: PostEntryAction.HOLD_AGGRESSIVELY,
        reason: "Secondary ignition — second expansion leg confirmed",
      };
    }

    // ── CONTINUATION_BUILD: healthy constructive pause after impulse ──
    // Must be evaluated BEFORE EXHAUST_RISK to avoid misclassifying healthy shelves.
    // CONTINUATION_BUILD is a HOLD state — action must be HOLD_AGGRESSIVELY when continuationCoeff strong.
    if (
      [SymbolState.EXPANSION_ACTIVE, SymbolState.CONTINUATION_BUILD].includes(
        currentState,
      ) &&
      continuationCoeff >= 60 &&
      holdCoeff >= 50 &&
      holdCoeff < 65
    ) {
      const contAction =
        continuationCoeff >= 75
          ? PostEntryAction.HOLD_AGGRESSIVELY
          : PostEntryAction.HOLD;
      return {
        state: SymbolState.CONTINUATION_BUILD,
        action: Action.IGNORE,
        postEntryAction: contAction,
        reason:
          continuationCoeff >= 75
            ? "Strong continuation build — second leg likely, hold aggressively"
            : "Constructive continuation shelf — hold while structure holds",
      };
    }

    // ── EXHAUST_RISK: holdCoeff 50–64 without a healthy continuation pattern ──
    if (holdCoeff < 65) {
      // If blow-off risk is also elevated, enter BLOW_OFF_RISK rather than generic exhaust
      if (blowOffRisk >= 50) {
        const isVerticalExtension =
          candles1m.length >= 3 &&
          candles1m.slice(-3).every((c) => c.close > c.open);
        if (isVerticalExtension) {
          return {
            state: SymbolState.BLOW_OFF_RISK,
            action: Action.IGNORE,
            postEntryAction: PostEntryAction.MONITOR_EXHAUSTION,
            reason:
              "Blow-off risk elevated during vertical extension — high exit sensitivity",
          };
        }
      }
      return {
        state: SymbolState.EXHAUST_RISK,
        action: Action.IGNORE,
        postEntryAction: PostEntryAction.MONITOR_EXHAUSTION,
        reason: "Exhaustion signals forming — hold with caution",
      };
    }

    // ── Strong hold (holdCoeff >= 65) ──

    // Blow-off risk gate during strong hold — vertical extension with blowOff >= 50
    if (blowOffRisk >= 50 && holdCoeff < 80) {
      const isVerticalExtension =
        candles1m.length >= 3 &&
        candles1m.slice(-3).every((c) => c.close > c.open);
      if (isVerticalExtension) {
        return {
          state: SymbolState.BLOW_OFF_RISK,
          action: Action.IGNORE,
          postEntryAction: PostEntryAction.HOLD_AGGRESSIVELY,
          reason:
            "Vertical extension with blow-off risk — hold aggressively, monitor cluster",
        };
      }
    }

    if (holdCoeff >= 80) {
      // Very strong hold — check for blow-off with extreme vertical extension
      if (blowOffRisk >= 70) {
        const isVerticalExtension =
          candles1m.length >= 3 &&
          candles1m.slice(-3).every((c) => c.close > c.open);
        if (isVerticalExtension) {
          return {
            state: SymbolState.BLOW_OFF_RISK,
            action: Action.IGNORE,
            postEntryAction: PostEntryAction.HOLD_AGGRESSIVELY,
            reason:
              "Vertical extension with blow-off risk — hold aggressively, monitor",
          };
        }
      }

      return {
        state: SymbolState.EXPANSION_ACTIVE,
        action: Action.IGNORE,
        postEntryAction: PostEntryAction.HOLD_AGGRESSIVELY,
        reason: "Expansion strong — hold aggressively",
      };
    }

    return {
      state: SymbolState.EXPANSION_ACTIVE,
      action: Action.IGNORE,
      postEntryAction: PostEntryAction.HOLD,
      reason: "Release active — hold while structure intact",
    };
  }

  // ---- PRE-ENTRY: INVALIDATED check (structure-first) ----
  // Primary invalidation: price/structure broke. Coefficients are supportive only.
  const wasActive = [
    SymbolState.ARMED,
    SymbolState.ENTRY_NOW,
    SymbolState.LOADED,
    SymbolState.IGNITION,
    SymbolState.EXPANSION_ACTIVE,
  ].includes(currentState);

  if (wasActive && entryCoeff < 40) {
    return {
      state: SymbolState.INVALIDATED,
      action: Action.IGNORE,
      postEntryAction: null,
      reason: "Setup invalidated — prior bullish structure broken",
      blockerReason:
        "Price structure failed — coefficient collapse confirms invalidation",
    };
  }

  // ---- PRE-ENTRY: IGNITION detection ----
  const canIgnite =
    entryCoeff >= 85 &&
    flowState === FlowState.FLOW_CONFIRMS &&
    !hasBearishDivergence(divergenceState) &&
    isIgnitionCandle(candles1m);

  if (canIgnite) {
    return {
      state: SymbolState.IGNITION,
      action: Action.ENTRY_NOW,
      postEntryAction: null,
      reason: "Ignition detected — strong impulse with orderflow confirmation",
    };
  }

  // ---- PRE-ENTRY: ENTRY_NOW ----
  const entryNowConditions =
    entryCoeff >= 90 &&
    !isAdverseFlow(flowState) &&
    divergenceState !== DivergenceState.BEARISH_STRONG;

  // ---- PRE-ENTRY: Derive state from EntryCoefficient ----
  let derivedState: SymbolState;
  let action: Action;
  let reason: string;
  let blockerReason: string | undefined;
  let nextUnlock: string | undefined;
  let reversalLoaded: boolean | undefined;

  if (entryCoeff >= 90 && entryNowConditions) {
    derivedState = SymbolState.ENTRY_NOW;
    action = Action.ENTRY_NOW;
    reason =
      "15m context strong, 5m loaded, 1m trigger firing — entry window open";
  } else if (entryCoeff >= 78) {
    derivedState = SymbolState.ARMED;
    action = Action.AWAIT_TRIGGER;
    reason = "Setup armed — awaiting 1m trigger confirmation";
    if (entryCoeff >= 90) {
      blockerReason = isAdverseFlow(flowState)
        ? "Adverse orderflow blocking entry"
        : divergenceState === DivergenceState.BEARISH_STRONG
          ? "Strong bearish divergence blocking"
          : undefined;
      nextUnlock = "Clear flow + no bearish divergence";
    } else {
      nextUnlock = "EntryCoefficient reach 90+";
    }
  } else if (entryCoeff >= 68) {
    // ── LOADED 2-path discipline ──────────────────────────────────────────────
    const loadedResult = evaluateLoadedPath({
      accumulation5m: entryComponents.accumulation5m,
      compression5m: entryComponents.compression5m,
      trigger1m: entryComponents.trigger1m,
      orderflowConfirm: entryComponents.orderflowConfirm,
      reliability: entryComponents.reliability,
      reversalFlagActive: false, // No reversal logic in base path; adapter sets this if active
    });

    if (loadedResult.allowed) {
      derivedState = SymbolState.LOADED;
      action = Action.PREPARE;
      reason = loadedResult.reversalLoaded
        ? "Reversal structure reclaimed — LOADED via reversal path"
        : "5m accumulation mature — setup loaded for trigger";
      reversalLoaded = loadedResult.reversalLoaded;
      nextUnlock = "Trigger1m score + orderflow confirmation";
    } else {
      // Blocked from LOADED — compression mature but not all conditions met
      // If compression is the blocker, use COMPRESSING (structure tightening but not ready)
      const compressionMature = entryComponents.compression5m >= 50;
      derivedState = compressionMature
        ? SymbolState.COMPRESSING
        : SymbolState.ACCUMULATING;
      action = Action.WATCH;
      reason = compressionMature
        ? "Compression mature — waiting for remaining LOADED conditions"
        : "Accumulation building — compression not yet sufficient for LOADED";
      blockerReason = loadedResult.blockerReason;
      nextUnlock = compressionMature
        ? "Accumulation score + orderflow confirmation"
        : "Compression tighten + trigger form";
    }
  } else if (entryCoeff >= 58) {
    // COMPRESSING: pressure tightening, structure is maturing toward LOADED
    derivedState = SymbolState.COMPRESSING;
    action = Action.WATCH;
    reason = "Compression phase — pressure tightening, structure maturing";
    nextUnlock = "EntryCoefficient reach 68+ with acc+compression thresholds";
  } else if (entryCoeff >= 48) {
    // ACCUMULATING: buy-side build forming, not yet compressing
    derivedState = SymbolState.ACCUMULATING;
    action = Action.WATCH;
    reason = "Accumulation building — not yet tradable";
    nextUnlock = "Compression tighten + trigger form";
  } else if (entryCoeff >= 38) {
    derivedState = SymbolState.BUILDING;
    action = Action.IGNORE;
    reason = "Early structure forming — not tradable yet";
    nextUnlock = "EntryCoefficient reach 50+";
  } else {
    derivedState = SymbolState.IDLE;
    action = Action.IGNORE;
    reason = "No meaningful long setup";
    blockerReason = "Entry coefficient too low";
    nextUnlock = "Bullish 15m context + 5m accumulation begin";
  }

  return {
    state: derivedState,
    action,
    postEntryAction: null,
    reason,
    blockerReason,
    nextUnlock,
    reversalLoaded,
  };
}

export function computeSymbolState(
  entryCoeff: number,
  holdCoeff: number,
  exitCoeff: number,
  flowState: FlowState,
  divergenceState: DivergenceState,
  candles1m: Candle[],
  currentState: SymbolState,
  hasPosition: boolean,
  existingData?: Partial<SymbolData>,
  continuationCoeff = 0,
  blowOffRisk = 0,
  entryComponents?: {
    accumulation5m: number;
    compression5m: number;
    trigger1m: number;
    orderflowConfirm: number;
    reliability: number;
  },
  clusterStrength = 0,
  runtimeUnsafe = false,
  runtimeDegraded = false,
): StateResult {
  // Defaults for entry components if not provided
  const components = entryComponents ?? {
    accumulation5m: 0,
    compression5m: 0,
    trigger1m: 0,
    orderflowConfirm: 0,
    reliability: 0,
  };

  // Compute raw proposed state
  const raw = computeRawState(
    entryCoeff,
    holdCoeff,
    exitCoeff,
    continuationCoeff,
    blowOffRisk,
    flowState,
    divergenceState,
    candles1m,
    currentState,
    hasPosition,
    components,
    clusterStrength,
    runtimeUnsafe,
    runtimeDegraded,
  );

  // Skip stabilization for immediate exit/invalidation/blow-off states
  const bypassStabilization =
    raw.state === SymbolState.EXIT_NOW ||
    raw.state === SymbolState.EXIT_PRESSURE ||
    raw.state === SymbolState.INVALIDATED ||
    raw.state === SymbolState.IGNITION ||
    raw.state === SymbolState.ENTRY_NOW ||
    raw.state === SymbolState.BLOW_OFF_RISK ||
    raw.state === SymbolState.EXHAUST_RISK;

  if (bypassStabilization || !existingData?.symbol) {
    return raw;
  }

  const now = Date.now();
  const { committedState, isNewStateCommitted } = stabilizeState({
    symbol: existingData.symbol,
    proposedState: raw.state,
    entryCoeff,
    existingData,
    now,
  });

  if (!isNewStateCommitted && committedState !== raw.state) {
    // Return the held state with a reason that reflects the stabilizer
    return {
      state: committedState,
      action: raw.action,
      postEntryAction: raw.postEntryAction,
      reason: existingData.stateReason ?? raw.reason,
    };
  }

  return { ...raw, state: committedState };
}

export function getEntryMap(
  currentPrice: number,
  candles15m: Candle[],
  entryCoeff: number,
) {
  if (entryCoeff < 70) return null;

  const atr =
    candles15m.length >= 5
      ? candles15m.slice(-14).reduce((s, c, i, arr) => {
          if (i === 0) return s + (c.high - c.low);
          return (
            s +
            Math.max(
              c.high - c.low,
              Math.abs(c.high - arr[i - 1].close),
              Math.abs(c.low - arr[i - 1].close),
            )
          );
        }, 0) / Math.min(14, candles15m.length)
      : currentPrice * 0.005;

  const swingLow =
    candles15m.length >= 5
      ? Math.min(...candles15m.slice(-10).map((c) => c.low))
      : currentPrice * 0.99;

  const initialSL = Math.max(swingLow, currentPrice - atr * 1.5);
  const tp1 = currentPrice + atr * 2;
  const tp2 = currentPrice + atr * 4;

  return {
    entryPrice: currentPrice,
    initialSL,
    tp1,
    tp2,
    breakEvenTrigger: currentPrice + atr,
  };
}
