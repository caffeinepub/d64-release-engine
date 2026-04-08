import {
  MOCK_SEED_PRICES,
  PRIORITY_SYMBOLS,
  SYMBOL_UNIVERSE,
} from "../data/symbolUniverse";
import { useD64Store } from "../store/d64Store";
import type {
  ActionPacket,
  ActionPermission,
  Candle,
  CanonicalPacket,
  D64Event,
  DimensionPacket,
  EgressPacket,
  GroupPacket,
  IngressPacket,
  IngressRawPayload,
  NormalizedPacket,
  RadarEvent,
  StabilizedPacket,
  SymbolData,
} from "../types/d64";
import {
  D64EventType,
  DivergenceState,
  EventSeverity,
  FlowState,
  PriorityTier,
  RuntimeClass,
  RuntimeHealth,
  SymbolState,
} from "../types/d64";
import type { DiscoveryMode } from "../types/d64";
import {
  computeDivergenceState,
  computeFlowState,
  computeTrailingSL,
  deepCompute,
  fetchMultipleTickers,
} from "./binanceAdapter";
import {
  computeBlowOffRisk,
  computeEntryCoefficient,
  computeExitCoefficient,
  computeHoldCoefficient,
  computeReleaseRank,
} from "./coefficients";
import { classifyDataState, getStaleThresholdMs } from "./dataStateClassifier";
import { saveRadarEvents, saveStableStatesThrottled } from "./localCache";
import { isMacroLeader, metricsCollector } from "./metricsCollector";
import { runtimeHealthManager } from "./runtimeHealthManager";
import { computeSymbolState } from "./stateMachine";
import {
  capReliability,
  classifyPriorityTier,
  classifyTier,
  computeRuntimeHealth,
  crossedBand,
  getAllCached,
  getCached,
  getCriticalSymbols,
  recordEventEmitted,
  setCached,
  setPriorityTier,
  setTier,
  shouldSuppressEvent,
  updateFreshness,
  updatePriorCycleValues,
} from "./symbolCache";

// ─── Mock data generation ─────────────────────────────────────────────────────

const mockPrices: Record<string, number> = { ...MOCK_SEED_PRICES };
const mockTrends: Record<string, number> = {};
const mockStateProgress: Record<string, number> = {};
const stateTransitionCounts: Record<string, number> = {};

for (const sym of SYMBOL_UNIVERSE) {
  mockTrends[sym] = Math.random() > 0.5 ? 1 : -1;
  mockStateProgress[sym] = Math.random() * 100;
  stateTransitionCounts[sym] = 0;
}

function generateMockCandles(
  symbol: string,
  interval: string,
  count: number,
): Candle[] {
  const basePrice = mockPrices[symbol] ?? 100;
  const intervalMs =
    interval === "15m" ? 900000 : interval === "5m" ? 300000 : 60000;
  const now = Date.now();
  const candles: Candle[] = [];

  let price = basePrice * (0.95 + Math.random() * 0.1);
  const trend = mockTrends[symbol] ?? 1;
  const progress = mockStateProgress[symbol] ?? 50;

  for (let i = count; i >= 0; i--) {
    const openTime = now - i * intervalMs;
    const bias = trend * (progress > 60 ? 0.001 : 0.0003);
    const move = price * (bias + (Math.random() - 0.48) * 0.003);
    const open = price;
    const close = price + move;
    const high = Math.max(open, close) * (1 + Math.random() * 0.001);
    const low = Math.min(open, close) * (1 - Math.random() * 0.001);
    const volume =
      basePrice * (50 + Math.random() * 200) * (progress > 70 ? 1.5 : 1);
    candles.push({
      openTime,
      open,
      high,
      low,
      close,
      volume,
      closeTime: openTime + intervalMs - 1,
    });
    price = close;
  }

  mockPrices[symbol] = price;
  return candles;
}

function generateMockTickers(): Record<
  string,
  { price: number; change24h: number }
> {
  const result: Record<string, { price: number; change24h: number }> = {};
  for (const sym of SYMBOL_UNIVERSE) {
    const base = MOCK_SEED_PRICES[sym] ?? 100;
    const trend = mockTrends[sym] ?? 1;
    mockStateProgress[sym] = Math.min(
      100,
      (mockStateProgress[sym] ?? 50) + trend * (Math.random() * 2 - 0.5),
    );
    if (mockStateProgress[sym] > 95) {
      mockTrends[sym] = -1;
      mockStateProgress[sym] = 95;
    } else if (mockStateProgress[sym] < 5) {
      mockTrends[sym] = 1;
      mockStateProgress[sym] = 5;
    }
    result[sym] = {
      price: mockPrices[sym] ?? base,
      change24h: (mockStateProgress[sym] - 50) * 0.2,
    };
  }
  return result;
}

// ─── Packet ID generation ─────────────────────────────────────────────────────

let _packetCounter = 0;
function generatePacketId(symbol: string): string {
  return `${symbol}-${Date.now()}-${++_packetCounter}`;
}

// ─── Deep compute tracking ────────────────────────────────────────────────────

const activeDeepCompute = new Set<string>();

export function getDeepComputeSymbols(): string[] {
  return Array.from(activeDeepCompute);
}

// ─── Continuation coefficient (stage-local utility) ──────────────────────────

function computeContinuationCoefficient(
  candles5m: Candle[],
  candles1m: Candle[],
  flowState: FlowState,
  divergenceState: DivergenceState,
  reliability: number,
): { total: number; components: SymbolData["continuationComponents"] } {
  if (candles5m.length < 5 || candles1m.length < 5) {
    const empty = {
      structureHoldQuality: 0,
      breakoutAcceptanceQuality: 0,
      pullbackHealth: 0,
      orderflowPersistence: 0,
      volumeContinuation: 0,
      recoveryStrength: 0,
      higherLowIntegrity5m: 0,
      reliability: 0,
      bearishDivergencePenalty: 0,
      total: 0,
    };
    return { total: 0, components: empty };
  }

  const recent5m = candles5m.slice(-10);
  const recent1m = candles1m.slice(-10);

  const ma5 = recent5m.slice(-5).reduce((s, c) => s + c.close, 0) / 5;
  const lastClose5m = recent5m[recent5m.length - 1]?.close ?? 0;
  const structureHoldQuality =
    lastClose5m > ma5 ? 70 + Math.random() * 20 : 30 + Math.random() * 20;

  const breakoutRef = recent5m[recent5m.length - 5]?.open ?? lastClose5m;
  const breakoutAcceptanceQuality =
    lastClose5m > breakoutRef
      ? 65 + Math.random() * 25
      : 25 + Math.random() * 20;

  const pullbackDepth = recent5m
    .slice(-3)
    .filter((c) => c.close < c.open).length;
  const pullbackHealth =
    pullbackDepth === 0 ? 80 : pullbackDepth === 1 ? 60 : 30;

  const orderflowPersistence =
    flowState === FlowState.FLOW_CONFIRMS
      ? 80 + Math.random() * 15
      : flowState === FlowState.FLOW_NEUTRAL
        ? 50 + Math.random() * 15
        : 20 + Math.random() * 20;

  const avgVol = recent5m.slice(-5).reduce((s, c) => s + c.volume, 0) / 5;
  const lastVol = recent5m[recent5m.length - 1]?.volume ?? avgVol;
  const volumeContinuation =
    lastVol > avgVol * 0.8 ? 65 + Math.random() * 25 : 30 + Math.random() * 20;

  const lastBullish1m = recent1m.filter((c) => c.close > c.open).length;
  const recoveryStrength = (lastBullish1m / recent1m.length) * 100;

  const lows5m = recent5m.slice(-5).map((c) => c.low);
  const higherLows = lows5m.every((v, i) => i === 0 || v >= lows5m[i - 1]);
  const higherLowIntegrity5m = higherLows ? 80 : 40;

  const bearishDivergencePenalty =
    divergenceState === DivergenceState.BEARISH_STRONG
      ? 20
      : divergenceState === DivergenceState.BEARISH_MEDIUM
        ? 10
        : 0;

  const raw =
    0.22 * structureHoldQuality +
    0.18 * breakoutAcceptanceQuality +
    0.16 * pullbackHealth +
    0.14 * orderflowPersistence +
    0.1 * volumeContinuation +
    0.08 * recoveryStrength +
    0.06 * higherLowIntegrity5m +
    0.06 * reliability -
    bearishDivergencePenalty;

  const total = Math.max(0, Math.min(100, raw));

  return {
    total,
    components: {
      structureHoldQuality,
      breakoutAcceptanceQuality,
      pullbackHealth,
      orderflowPersistence,
      volumeContinuation,
      recoveryStrength,
      higherLowIntegrity5m,
      reliability,
      bearishDivergencePenalty,
      total,
    },
  };
}

// ─── Canonical Packet Pipeline ────────────────────────────────────────────────
// Each stage function accepts only its input packet and returns only its output packet.
// No cross-stage mutation.

/**
 * Stage 1 → 2: Build an IngressPacket from raw data.
 */
function buildIngressPacket(
  symbol: string,
  tier: PriorityTier,
  rawData: IngressRawPayload,
  packetId: string,
  pipelineStart: number,
): IngressPacket {
  const now = performance.now();
  const valid =
    rawData.candles1m !== undefined ||
    rawData.candles5m !== undefined ||
    rawData.price !== undefined;

  const sourceType =
    rawData.candles15m !== undefined ||
    rawData.candles5m !== undefined ||
    rawData.candles1m !== undefined
      ? rawData.price !== undefined
        ? "combined"
        : "candles"
      : "ticker";

  return {
    entityId: symbol,
    packetId,
    timestamp: Date.now(),
    sourceStage: "INGRESS",
    targetStage: "NORMALIZED",
    priorityTier: tier,
    freshnessMs: 0,
    computeTimeMs: now - pipelineStart,
    pipelineStartMs: pipelineStart,
    rawPayload: rawData,
    sourceType,
    receivedAt: Date.now(),
    valid,
    rejectionReason: valid ? undefined : "No usable data in payload",
  };
}

/**
 * Stage 2 → 3: Normalize raw payload — compute flow and divergence states.
 * This stage derives flowState and divergenceState from candle data.
 */
function normalizePacket(
  ingress: IngressPacket,
  existingData: Partial<SymbolData> | undefined,
): NormalizedPacket {
  const now = performance.now();
  const raw = ingress.rawPayload;

  const candles15m = raw.candles15m ?? existingData?.candles15m ?? [];
  const candles5m = raw.candles5m ?? existingData?.candles5m ?? [];
  const candles1m = raw.candles1m ?? existingData?.candles1m ?? [];
  const price =
    raw.price ??
    (candles1m.length > 0 ? candles1m[candles1m.length - 1].close : 0);

  const flowState =
    candles1m.length > 0
      ? computeFlowState(candles1m)
      : (existingData?.flowState ?? FlowState.FLOW_NEUTRAL);

  const divergenceState =
    candles5m.length > 0 && candles1m.length > 0
      ? computeDivergenceState(candles5m, candles1m)
      : (existingData?.divergenceState ?? DivergenceState.NONE);

  const cached = getCached(ingress.entityId);
  const lastPoll = cached.lastPollAt ?? 0;
  const freshnessMs = lastPoll > 0 ? Date.now() - lastPoll : 0;
  const staleAfterMs =
    cached.staleAfterMs ??
    (ingress.priorityTier === PriorityTier.CRITICAL
      ? 5_000
      : ingress.priorityTier === PriorityTier.HOT
        ? 10_000
        : ingress.priorityTier === PriorityTier.WARM
          ? 20_000
          : 45_000);
  const staleFlag = freshnessMs > staleAfterMs;

  const runtimeClass =
    ingress.priorityTier === PriorityTier.CRITICAL
      ? RuntimeClass.CRITICAL
      : ingress.priorityTier === PriorityTier.HOT
        ? RuntimeClass.HOT
        : ingress.priorityTier === PriorityTier.WARM
          ? RuntimeClass.WARM
          : RuntimeClass.COLD;

  return {
    ...ingress,
    sourceStage: "NORMALIZED",
    targetStage: "DIMENSION",
    computeTimeMs: now - ingress.pipelineStartMs,
    freshnessMs,
    price,
    candles15m,
    candles5m,
    candles1m,
    flowState,
    divergenceState,
    lastMeaningfulUpdateAt: existingData?.lastMeaningfulUpdateAt ?? 0,
    staleFlag,
    runtimeClass,
  };
}

/**
 * Stage 3 → 4: Extract dimension scores from candle data.
 * This is the start of deepCompute territory — symbol is added to activeDeepCompute.
 */
function extractDimensions(normalized: NormalizedPacket): DimensionPacket {
  const now = performance.now();
  const { candles15m, candles5m, candles1m } = normalized;

  // Derive dimension scores from entry coefficient components
  const entryResult = computeEntryCoefficient(
    candles15m,
    candles5m,
    candles1m,
    normalized.flowState,
    normalized.divergenceState,
  );

  return {
    ...normalized,
    sourceStage: "DIMENSION",
    targetStage: "GROUP",
    computeTimeMs: now - normalized.pipelineStartMs,
    context15m: entryResult.context15m,
    accumulation5m: entryResult.accumulation5m,
    compression5m: entryResult.compression5m,
    trigger1m: entryResult.trigger1m,
    orderflowConfirm: entryResult.orderflowConfirm,
    bullishDivergence: entryResult.bullishDivergence,
    bearishDivergencePenalty:
      normalized.divergenceState === DivergenceState.BEARISH_STRONG
        ? 20
        : normalized.divergenceState === DivergenceState.BEARISH_MEDIUM
          ? 10
          : 0,
    moveWorthTrading: entryResult.moveWorthTrading > 50,
    invalidationClarity: entryResult.invalidationClarity,
  };
}

/**
 * Stage 4 → 5: Compute group scores and all coefficient components.
 */
function computeGroups(
  dimension: DimensionPacket,
  existingData: Partial<SymbolData> | undefined,
): GroupPacket {
  const now = performance.now();

  // DimensionPacket now extends PipelineAccumulator — access candles/flow/divergence directly
  const candles15m = dimension.candles15m;
  const candles5m = dimension.candles5m;
  const candles1m = dimension.candles1m;

  const entryPrice = existingData?.position?.entryPrice ?? 0;

  const entryComponents = computeEntryCoefficient(
    candles15m,
    candles5m,
    candles1m,
    dimension.flowState,
    dimension.divergenceState,
  );

  const holdComponents = computeHoldCoefficient(
    candles5m,
    candles1m,
    dimension.flowState,
    dimension.divergenceState,
    entryPrice,
  );

  const exitComponents = computeExitCoefficient(
    candles5m,
    candles1m,
    dimension.flowState,
    dimension.divergenceState,
    entryPrice,
    candles15m,
  );

  // Apply reliability cap at engine layer for score-store consistency
  const runtimeHealth = computeRuntimeHealth(dimension.entityId, Date.now());
  const rawReliability = entryComponents.reliability;
  const cappedReliability = capReliability(rawReliability, runtimeHealth);
  if (cappedReliability !== rawReliability) {
    entryComponents.reliability = cappedReliability;
  }

  const isPostIgnition = existingData?.state
    ? [
        SymbolState.EXPANSION_ACTIVE,
        SymbolState.CONTINUATION_BUILD,
        SymbolState.SECONDARY_IGNITION,
        SymbolState.BLOW_OFF_RISK,
        SymbolState.EXHAUST_RISK,
      ].includes(existingData.state)
    : false;

  const { components: continuationComponents } = isPostIgnition
    ? computeContinuationCoefficient(
        candles5m,
        candles1m,
        dimension.flowState,
        dimension.divergenceState,
        cappedReliability,
      )
    : {
        components: {
          structureHoldQuality: 0,
          breakoutAcceptanceQuality: 0,
          pullbackHealth: 0,
          orderflowPersistence: 0,
          volumeContinuation: 0,
          recoveryStrength: 0,
          higherLowIntegrity5m: 0,
          reliability: 0,
          bearishDivergencePenalty: 0,
          total: 0,
        },
      };

  const blowOffRisk = computeBlowOffRisk(
    candles1m,
    candles15m,
    dimension.divergenceState,
  );

  // Group scores: weighted aggregates for the 4 D64 groups
  const contextGroup = dimension.context15m;
  const activationGroup =
    (dimension.accumulation5m + dimension.compression5m) / 2;
  const executionGroup = (dimension.trigger1m + dimension.orderflowConfirm) / 2;
  const reliabilityGroup = cappedReliability;

  return {
    ...dimension,
    sourceStage: "GROUP",
    targetStage: "CANONICAL",
    computeTimeMs: now - dimension.pipelineStartMs,
    contextGroup,
    activationGroup,
    executionGroup,
    reliabilityGroup,
    blowOffRisk,
    entryComponents,
    holdComponents,
    continuationComponents,
    exitComponents,
  };
}

/**
 * Stage 5 → 6: Resolve canonical state using the state machine.
 */
function resolveCanonical(
  group: GroupPacket,
  existingData: Partial<SymbolData> | undefined,
): CanonicalPacket {
  const now = performance.now();
  // GroupPacket now extends PipelineAccumulator — access candles/flow/divergence directly

  const entryCoeff = group.entryComponents.total;
  const holdCoeff = group.holdComponents.total;
  const exitCoeff = group.exitComponents.total;
  const continuationCoeff = group.continuationComponents.total;
  const hasPosition = !!existingData?.position;
  const currentState = existingData?.state ?? SymbolState.IDLE;
  const cappedReliability = group.entryComponents.reliability;

  const stateResult = computeSymbolState(
    entryCoeff,
    holdCoeff,
    exitCoeff,
    group.flowState,
    group.divergenceState,
    group.candles1m,
    currentState,
    hasPosition,
    existingData as SymbolData | undefined,
    continuationCoeff,
    group.blowOffRisk,
    {
      accumulation5m: group.accumulation5m,
      compression5m: group.compression5m,
      trigger1m: group.trigger1m,
      orderflowConfirm: group.orderflowConfirm,
      reliability: cappedReliability,
    },
  );

  // Map state machine output to ActionPermission
  const permission: ActionPermission =
    stateResult.postEntryAction ?? stateResult.action;

  // Derive urgency from state
  const urgency =
    stateResult.state === SymbolState.ENTRY_NOW ||
    stateResult.state === SymbolState.EXIT_NOW
      ? ("CRITICAL" as const)
      : stateResult.state === SymbolState.IGNITION ||
          stateResult.state === SymbolState.EXIT_PRESSURE
        ? ("HIGH" as const)
        : stateResult.state === SymbolState.ARMED ||
            stateResult.state === SymbolState.EXHAUST_RISK
          ? ("MEDIUM" as const)
          : ("LOW" as const);

  // Priority classification
  const isSelected = useD64Store.getState().selectedSymbol === group.entityId;
  const priority = classifyPriorityTier(
    group.entityId,
    stateResult.state,
    entryCoeff,
    isSelected,
  );

  return {
    ...group,
    sourceStage: "CANONICAL",
    targetStage: "STABILIZED",
    computeTimeMs: now - group.pipelineStartMs,
    entryCoeff,
    holdCoeff,
    continuationCoeff,
    exitCoeff,
    blowOffRisk: group.blowOffRisk,
    state: stateResult.state,
    permission,
    mainBlocker: stateResult.blockerReason ?? null,
    nextUnlockCondition: null,
    reliability: cappedReliability,
    priority,
    urgency,
  };
}

/**
 * Stage 6 → 7: Apply stabilization — suppress noise, enforce hold windows.
 */
function stabilizePacket(
  canonical: CanonicalPacket,
  existingData: Partial<SymbolData> | undefined,
): StabilizedPacket {
  const now = performance.now();
  const wallNow = Date.now();

  const previousState = existingData?.state ?? SymbolState.IDLE;
  const stateChanged = previousState !== canonical.state;

  // Stabilized state defaults to what canonical resolved
  let stabilizedState = canonical.state;
  let stabilizationApplied = false;
  let stabilizationReason: string | null = null;

  // Anti-flicker: if state changed but not enough time held, suppress demotion
  const minHoldMs = 3_000; // minimum 3s before allowing demotion
  const heldSince = existingData?.stateHeldSinceMs ?? wallNow;
  const timeInState = wallNow - heldSince;

  const isDemotion =
    previousState > canonical.state &&
    previousState !== SymbolState.IDLE &&
    previousState !== SymbolState.INVALIDATED;

  if (
    stateChanged &&
    isDemotion &&
    timeInState < minHoldMs &&
    previousState !== SymbolState.EXIT_NOW
  ) {
    // Suppress demotion — hold the previous state
    stabilizedState = previousState;
    stabilizationApplied = true;
    stabilizationReason = `Demotion suppressed — state held for only ${timeInState}ms (min ${minHoldMs}ms)`;
  }

  // Cooldown window: respect transition cooldown
  const cooldownUntil = existingData?.transitionCooldownUntilMs ?? 0;
  if (stateChanged && wallNow < cooldownUntil && !stabilizationApplied) {
    stabilizedState = previousState;
    stabilizationApplied = true;
    stabilizationReason = `Transition cooldown active until ${cooldownUntil}`;
  }

  const stateChangedAt = stateChanged
    ? wallNow
    : (existingData?.stateChangedAt ?? wallNow);

  return {
    ...canonical,
    sourceStage: "STABILIZED",
    targetStage: "ACTION",
    computeTimeMs: now - canonical.pipelineStartMs,
    stabilizedState,
    previousState,
    stateChangedAt,
    stabilizationApplied,
    stabilizationReason,
  };
}

/**
 * Stage 7 → 8: Compute final action and apply runtime safety gate.
 */
function computeAction(stabilized: StabilizedPacket): ActionPacket {
  const now = performance.now();

  const runtimeHealth = computeRuntimeHealth(stabilized.entityId, Date.now());
  const healthReport = runtimeHealthManager.getHealthReport();
  const entryBlocked = !healthReport.entryPermitted;
  const entryBlockReason = healthReport.entryBlockReason;

  // Build unsafe reasons list
  const unsafeReasons: string[] = [];
  if (runtimeHealth === RuntimeHealth.UNSAFE)
    unsafeReasons.push("Runtime UNSAFE — staleness too high");
  if (runtimeHealth === RuntimeHealth.DEGRADED)
    unsafeReasons.push("Runtime DEGRADED — data freshness reduced");
  if (entryBlocked && entryBlockReason) unsafeReasons.push(entryBlockReason);

  // Reliability cap from runtime health
  const reliabilityCap =
    runtimeHealth === RuntimeHealth.UNSAFE
      ? 39
      : runtimeHealth === RuntimeHealth.DEGRADED
        ? 59
        : runtimeHealth === RuntimeHealth.MINOR_STALENESS
          ? 79
          : 100;

  // Derive next best action label from stabilized state
  const state = stabilized.stabilizedState;
  const nextBestAction =
    state === SymbolState.ENTRY_NOW
      ? "ENTRY_NOW"
      : state === SymbolState.ARMED
        ? "PREPARE"
        : state === SymbolState.LOADED
          ? "AWAIT_TRIGGER"
          : state === SymbolState.EXIT_NOW
            ? "EXIT_NOW"
            : state === SymbolState.EXIT_PRESSURE
              ? "EXIT_PRESSURE"
              : state === SymbolState.EXHAUST_RISK
                ? "MONITOR_EXHAUSTION"
                : state === SymbolState.EXPANSION_ACTIVE ||
                    state === SymbolState.SECONDARY_IGNITION
                  ? "HOLD_AGGRESSIVELY"
                  : state === SymbolState.CONTINUATION_BUILD
                    ? "MONITOR_CONTINUATION"
                    : state === SymbolState.BLOW_OFF_RISK
                      ? "MONITOR_EXHAUSTION"
                      : state === SymbolState.IGNITION
                        ? "HOLD_AGGRESSIVELY"
                        : state === SymbolState.ACCUMULATING ||
                            state === SymbolState.COMPRESSING ||
                            state === SymbolState.BUILDING
                          ? "WATCH"
                          : "IGNORE";

  const actionLabel = nextBestAction.replace(/_/g, " ");

  return {
    ...stabilized,
    sourceStage: "ACTION",
    targetStage: "EGRESS",
    computeTimeMs: now - stabilized.pipelineStartMs,
    nextBestAction,
    actionLabel,
    entryBlocked,
    entryBlockReason,
    runtimeHealthClass: runtimeHealth,
    unsafeReasons,
    reliabilityCap,
  };
}

/**
 * Stage 8: Build EgressPacket — determine discovery mode, tier changes,
 * emit events, and prepare final store-write payload.
 */
function buildEgress(
  action: ActionPacket,
  existingData: Partial<SymbolData> | undefined,
  trailingSL: number | undefined,
  stateResult: {
    action: import("../types/d64").Action;
    postEntryAction: import("../types/d64").PostEntryAction | null;
    reason: string;
  },
): EgressPacket {
  const now = performance.now();
  // ActionPacket now extends PipelineAccumulator — access candles/flow/divergence/components directly

  // Discovery vs Decision mode
  const DECISION_STATES = new Set<SymbolState>([
    SymbolState.LOADED,
    SymbolState.ARMED,
    SymbolState.ENTRY_NOW,
    SymbolState.IGNITION,
    SymbolState.EXPANSION_ACTIVE,
    SymbolState.CONTINUATION_BUILD,
    SymbolState.SECONDARY_IGNITION,
    SymbolState.BLOW_OFF_RISK,
    SymbolState.EXHAUST_RISK,
    SymbolState.EXIT_PRESSURE,
    SymbolState.EXIT_NOW,
  ]);

  const discoveryMode: DiscoveryMode =
    action.entryCoeff >= 65 ||
    action.holdCoeff >= 70 ||
    DECISION_STATES.has(action.stabilizedState)
      ? "DECISION"
      : "DISCOVERY";

  // Tier change detection
  const prevPriorityTier =
    getCached(action.entityId).priorityTier ?? PriorityTier.COLD;
  const tierChanged = prevPriorityTier !== action.priority;

  // Emit-to-UI logic: only emit if something meaningful changed
  const prevEntryCoeff = existingData?.entryCoeff ?? 0;
  const prevHoldCoeff = existingData?.holdCoeff ?? 0;
  const prevExitCoeff = existingData?.exitCoeff ?? 0;
  const prevContCoeff = existingData?.continuationCoeff ?? 0;
  const stateChanged =
    action.stabilizedState !== (existingData?.state ?? SymbolState.IDLE);

  const coeffsChangedMeaningfully =
    stateChanged ||
    Math.abs(action.entryCoeff - prevEntryCoeff) >= 2.0 ||
    Math.abs(action.holdCoeff - prevHoldCoeff) >= 2.0 ||
    Math.abs(action.exitCoeff - prevExitCoeff) >= 2.0 ||
    Math.abs(action.continuationCoeff - prevContCoeff) >= 2.0;

  const emitToUI = coeffsChangedMeaningfully;
  const emitReason = emitToUI
    ? stateChanged
      ? "state_changed"
      : "coeff_band_changed"
    : null;

  return {
    ...action,
    sourceStage: "EGRESS",
    targetStage: "EGRESS",
    computeTimeMs: now - action.pipelineStartMs,
    discoveryMode,
    tierChanged,
    previousTier: tierChanged ? prevPriorityTier : null,
    emitToUI,
    emitReason,
    events: [],
    // Normalized data for store write — available directly from ActionPacket (via PipelineAccumulator)
    price: action.price,
    candles15m: action.candles15m,
    candles5m: action.candles5m,
    candles1m: action.candles1m,
    flowState: action.flowState,
    divergenceState: action.divergenceState,
    // Components
    entryComponents: action.entryComponents,
    holdComponents: action.holdComponents,
    exitComponents: action.exitComponents,
    continuationComponents: action.continuationComponents,
    // Action from state machine
    action: stateResult.action,
    postEntryAction: stateResult.postEntryAction,
    stateReason: stateResult.reason,
    trailingSL,
  };
}

// ─── Master pipeline orchestrator ─────────────────────────────────────────────

/**
 * Process a symbol through the full 8-stage canonical packet pipeline.
 * Stage 1-2 (INGRESS→NORMALIZED): Light — always runs.
 * Stage 3+ (DIMENSION→EGRESS): Deep — tracked in activeDeepCompute.
 */
async function processThroughPipeline(
  symbol: string,
  tier: PriorityTier,
  rawData: IngressRawPayload,
  store: ReturnType<typeof useD64Store.getState>,
): Promise<EgressPacket> {
  const pipelineStart = performance.now();
  const packetId = generatePacketId(symbol);
  const existing = store.symbols[symbol] as SymbolData | undefined;

  // Stage 1: INGRESS
  const ingress = buildIngressPacket(
    symbol,
    tier,
    rawData,
    packetId,
    pipelineStart,
  );

  // Stage 2: NORMALIZE (light — always runs)
  const normalized = normalizePacket(ingress, existing);

  // Stage 3+: DIMENSION and beyond = deepCompute territory
  activeDeepCompute.add(symbol);
  try {
    // Stage 3: DIMENSION
    const dimension = extractDimensions(normalized);

    // Stage 4: GROUP
    const group = computeGroups(dimension, existing);

    // Stage 5: CANONICAL
    const canonical = resolveCanonical(group, existing);

    // Stage 6: STABILIZE
    const stabilized = stabilizePacket(canonical, existing);

    // Stage 7: ACTION
    const action = computeAction(stabilized);

    // Compute trailing SL (needed for EGRESS)
    // ActionPacket extends PipelineAccumulator so candles are accessible directly
    const hasPosition = !!existing?.position;
    const entryPrice = existing?.position?.entryPrice ?? 0;
    const trailingSL = hasPosition
      ? computeTrailingSL(
          action.stabilizedState,
          action.candles1m,
          action.candles5m,
          entryPrice,
        )
      : undefined;

    // Re-derive state machine result for action/postEntryAction/reason fields
    // GroupPacket extends PipelineAccumulator so flowState/divergenceState/candles1m accessible directly
    const stateResult = computeSymbolState(
      action.entryCoeff,
      action.holdCoeff,
      action.exitCoeff,
      group.flowState,
      group.divergenceState,
      group.candles1m,
      existing?.state ?? SymbolState.IDLE,
      hasPosition,
      existing as SymbolData | undefined,
      action.continuationCoeff,
      action.blowOffRisk,
      {
        accumulation5m: group.accumulation5m,
        compression5m: group.compression5m,
        trigger1m: group.trigger1m,
        orderflowConfirm: group.orderflowConfirm,
        reliability: group.entryComponents.reliability,
      },
    );

    // Stage 8: EGRESS
    const egress = buildEgress(action, existing, trailingSL, stateResult);

    return egress;
  } finally {
    activeDeepCompute.delete(symbol);
  }
}

// ─── Symbol update using pipeline ─────────────────────────────────────────────

async function fetchAndUpdateSymbol(
  symbol: string,
  candleLimit: number,
  store: ReturnType<typeof useD64Store.getState>,
  tier: PriorityTier = PriorityTier.WARM,
): Promise<void> {
  const now = Date.now();
  let candles15m: Candle[];
  let candles5m: Candle[];
  let candles1m: Candle[];

  if (useMockMode) {
    candles15m = generateMockCandles(symbol, "15m", Math.min(50, candleLimit));
    candles5m = generateMockCandles(symbol, "5m", Math.min(50, candleLimit));
    candles1m = generateMockCandles(symbol, "1m", Math.min(30, candleLimit));
  } else {
    const { fetchCandles } = await import("./binanceAdapter");
    [candles15m, candles5m, candles1m] = await Promise.all([
      fetchCandles(symbol, "15m", Math.min(50, candleLimit)),
      fetchCandles(symbol, "5m", Math.min(50, candleLimit)),
      fetchCandles(symbol, "1m", Math.min(30, candleLimit)),
    ]);
  }

  const rawData: IngressRawPayload = { candles15m, candles5m, candles1m };
  const egress = await processThroughPipeline(symbol, tier, rawData, store);

  if (!egress.emitToUI) {
    updateFreshness(symbol);
    return;
  }

  updateFreshness(symbol);

  // Tier classification and cache update
  const isSelected = store.selectedSymbol === symbol;
  const newPriorityTier = egress.priority;
  const prevPriorityTier = getCached(symbol).priorityTier ?? PriorityTier.COLD;
  const runtimeClassTier = classifyTier(
    symbol,
    egress.stabilizedState,
    egress.entryCoeff,
    isSelected,
  );
  setTier(symbol, runtimeClassTier);

  // ── Data pipeline: classify data state ────────────────────────────────────
  const prevDataState = store.symbols[symbol]?.dataState;
  const tierForStale = egress.priority;
  const dataGateResult = classifyDataState(
    egress.candles15m.length,
    egress.candles5m.length,
    egress.candles1m.length,
    store.symbols[symbol]?.lastPollAt ?? 0,
    tierForStale,
    prevDataState,
  );
  const dataState = dataGateResult.state;
  const lastDataStateChangeAt =
    prevDataState !== dataState
      ? now
      : (store.symbols[symbol]?.lastDataStateChangeAt ?? now);

  // ── ReleaseRank: compute composite score ──────────────────────────────────
  const staleAfterMsForRank = getStaleThresholdMs(tierForStale);
  const releaseRank = computeReleaseRank(
    egress.entryComponents,
    egress.exitComponents,
    egress.continuationCoeff,
    egress.candles15m,
    egress.candles5m,
    egress.candles1m,
    dataState,
    prevDataState,
    store.symbols[symbol]?.lastPollAt ?? 0,
    staleAfterMsForRank,
  );

  if (prevPriorityTier !== newPriorityTier) {
    emitTierChangeEvent(
      symbol,
      prevPriorityTier,
      newPriorityTier,
      egress.stabilizedState !== egress.previousState
        ? "state_change"
        : "score_change",
    );
  }

  const staleAfterMs =
    runtimeClassTier === RuntimeClass.CRITICAL
      ? 5_000
      : runtimeClassTier === RuntimeClass.HOT
        ? 10_000
        : runtimeClassTier === RuntimeClass.WARM
          ? 20_000
          : 45_000;
  const isStale = now - (store.symbols[symbol]?.lastPollAt ?? 0) > staleAfterMs;

  const stateChanged = egress.stabilizedState !== egress.previousState;

  // Radar event emission based on state changes
  if (stateChanged && egress.previousState !== null) {
    stateTransitionCounts[symbol] = (stateTransitionCounts[symbol] ?? 0) + 1;

    let eventType: RadarEvent["eventType"] = "state_transition";
    if (egress.stabilizedState === SymbolState.IGNITION)
      eventType = "ignition_confirmed";
    else if (egress.stabilizedState === SymbolState.CONTINUATION_BUILD)
      eventType = "continuation_build";
    else if (egress.stabilizedState === SymbolState.SECONDARY_IGNITION)
      eventType = "secondary_ignition";
    else if (egress.stabilizedState === SymbolState.BLOW_OFF_RISK)
      eventType = "blow_off_risk";
    else if (egress.stabilizedState === SymbolState.ENTRY_NOW)
      eventType = "entry_signal";
    else if (egress.stabilizedState === SymbolState.EXIT_NOW)
      eventType = "exit_signal";
    else if (egress.stabilizedState === SymbolState.EXHAUST_RISK)
      eventType = "exhaustion_warning";

    if (!shouldSuppressEvent(symbol, eventType, now)) {
      store.addRadarEvent({
        id: genEventId(),
        timestamp: now,
        symbol,
        eventType,
        description: egress.stateReason,
        state: egress.stabilizedState,
        prevState: egress.previousState,
        coeffSnapshot: {
          entry: egress.entryCoeff,
          hold: egress.holdCoeff,
          exit: egress.exitCoeff,
          continuation: egress.continuationCoeff,
        },
      });
      recordEventEmitted(symbol, eventType, now);
      saveRadarEvents(useD64Store.getState().radarEvents);
    }
  }

  const existing = store.symbols[symbol];
  const prevFlow = existing?.flowState;
  const prevFlowBandConfirm = prevFlow === FlowState.FLOW_CONFIRMS;
  const newFlowBandConfirm = egress.flowState === FlowState.FLOW_CONFIRMS;
  if (!stateChanged && newFlowBandConfirm && !prevFlowBandConfirm) {
    const eventType = "flow_confirm";
    if (!shouldSuppressEvent(symbol, eventType, now)) {
      store.addRadarEvent({
        id: genEventId(),
        timestamp: now,
        symbol,
        eventType,
        description: `Orderflow confirms on ${symbol}`,
        state: egress.stabilizedState,
        coeffSnapshot: {
          entry: egress.entryCoeff,
          hold: egress.holdCoeff,
          exit: egress.exitCoeff,
          continuation: egress.continuationCoeff,
        },
      });
      recordEventEmitted(symbol, eventType, now);
    }
  }

  const prevEntryCoeff = existing?.entryCoeff ?? 0;
  if (!stateChanged && crossedBand(prevEntryCoeff, egress.entryCoeff)) {
    const eventType = "state_transition";
    if (!shouldSuppressEvent(symbol, eventType, now)) {
      store.addRadarEvent({
        id: genEventId(),
        timestamp: now,
        symbol,
        eventType,
        description: `${symbol} entry score crossed band: ${Math.round(egress.entryCoeff)}`,
        state: egress.stabilizedState,
        coeffSnapshot: {
          entry: egress.entryCoeff,
          hold: egress.holdCoeff,
          exit: egress.exitCoeff,
          continuation: egress.continuationCoeff,
        },
      });
      recordEventEmitted(symbol, eventType, now);
    }
  }

  queueSymbolUpdate(symbol, {
    price: egress.price,
    state: egress.stabilizedState,
    prevState: egress.previousState,
    stateReason: egress.stateReason,
    stateChangedAt: stateChanged ? now : (existing?.stateChangedAt ?? now),
    action: egress.action,
    postEntryAction: egress.postEntryAction,
    entryComponents: egress.entryComponents,
    holdComponents: egress.holdComponents,
    exitComponents: egress.exitComponents,
    continuationComponents: egress.continuationComponents,
    entryCoeff: egress.entryCoeff,
    holdCoeff: egress.holdCoeff,
    exitCoeff: egress.exitCoeff,
    continuationCoeff: egress.continuationCoeff,
    blowOffRisk: egress.blowOffRisk,
    flowState: egress.flowState,
    divergenceState: egress.divergenceState,
    candles15m: egress.candles15m,
    candles5m: egress.candles5m,
    candles1m: egress.candles1m,
    lastUpdated: now,
    lastPollAt: now,
    lastMeaningfulUpdateAt: now,
    isStale,
    staleAfterMs,
    runtimeClass: runtimeClassTier,
    priorityTier: newPriorityTier,
    runtimeHealth: egress.runtimeHealthClass,
    unsafeReasons: egress.unsafeReasons,
    discoveryMode: egress.discoveryMode,
    stateHeldSinceMs: stateChanged ? now : (existing?.stateHeldSinceMs ?? now),
    stateConfirmedAt: existing?.stateConfirmedAt ?? 0,
    transitionCooldownUntilMs: existing?.transitionCooldownUntilMs ?? 0,
    lastEmittedEventType: getCached(symbol).lastEmittedEventType ?? null,
    lastEmittedEventAt: getCached(symbol).lastEmittedEventAt ?? 0,
    trailingSL: egress.trailingSL,
    blockerReason: egress.mainBlocker,
    // v4: data pipeline
    dataState,
    dataGateResult,
    lastDataStateChangeAt,
    releaseRank,
  });

  // ── Prior cycle snapshot: update for next cycle's improving-asymmetry gate ─
  updatePriorCycleValues(
    symbol,
    egress.entryComponents.trigger1m,
    egress.entryComponents.compression5m,
    egress.entryComponents.accumulation5m,
    releaseRank.inputs.asymmetryScore,
    releaseRank.inputs.continuationPotential,
  );
}

// ─── Polling state ─────────────────────────────────────────────────────────────

let useMockMode = false;
let engineRunning = false;

// Per-tier completed-cycle guards — prevent overlap
const tierRunning: Record<PriorityTier, boolean> = {
  [PriorityTier.COLD]: false,
  [PriorityTier.WARM]: false,
  [PriorityTier.HOT]: false,
  [PriorityTier.CRITICAL]: false,
};

// Per-tier skip counters (rolling last-10 window of timestamps)
const tierSkips: Record<PriorityTier, number[]> = {
  [PriorityTier.COLD]: [],
  [PriorityTier.WARM]: [],
  [PriorityTier.HOT]: [],
  [PriorityTier.CRITICAL]: [],
};

// Timer handles for setTimeout-based completed-cycle loops
let layer1Handle: ReturnType<typeof setTimeout> | null = null;
let layer2Handle: ReturnType<typeof setTimeout> | null = null;
let layer3Handle: ReturnType<typeof setTimeout> | null = null;
let layer4Handle: ReturnType<typeof setTimeout> | null = null;

// Target cadences (ms)
const CADENCE = {
  COLD: 30_000,
  WARM: 5_000,
  HOT: 1_500,
  CRITICAL: 500,
} as const;

// CRITICAL batch size — adaptive: reduces by 1 if compute > 200ms (floor 1)
let criticalBatchSize = 3;

// UI emission throttle — batch pending updates
const pendingUpdates: Array<{ symbol: string; data: Partial<SymbolData> }> = [];
let uiFlushTimer: ReturnType<typeof setTimeout> | null = null;
const UI_FLUSH_INTERVAL_MS = 300;

function scheduleUIFlush(): void {
  if (uiFlushTimer) return;
  uiFlushTimer = setTimeout(() => {
    uiFlushTimer = null;
    if (pendingUpdates.length === 0) return;
    const batch = [...pendingUpdates];
    pendingUpdates.length = 0;
    useD64Store.getState().batchUpdateSymbols(batch);
    saveStableStatesThrottled(useD64Store.getState().symbols);
  }, UI_FLUSH_INTERVAL_MS);
}

function queueSymbolUpdate(symbol: string, data: Partial<SymbolData>): void {
  const idx = pendingUpdates.findIndex((u) => u.symbol === symbol);
  if (idx >= 0) {
    pendingUpdates[idx].data = { ...pendingUpdates[idx].data, ...data };
  } else {
    pendingUpdates.push({ symbol, data });
  }
  scheduleUIFlush();
}

function genEventId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Record a cycle skip for a tier.
 * Maintains a rolling window of last 10 skip records.
 */
function recordTierSkip(tier: PriorityTier): void {
  const now = Date.now();
  tierSkips[tier].push(now);
  if (tierSkips[tier].length > 10) tierSkips[tier].shift();
  const total = tierSkips[tier].length;
  metricsCollector.recordSkippedCycle(tier);
  runtimeHealthManager.recordSkippedCycle(tier, total);
}

/**
 * After a tier cycle completes, check if actual cadence violated target * 3.
 */
function checkCadenceViolation(tier: PriorityTier, targetMs: number): void {
  const physics = metricsCollector.getTierPhysics()[tier];
  if (physics.actualCadenceMs > 0) {
    runtimeHealthManager.recordCadenceViolation(
      tier,
      physics.actualCadenceMs,
      targetMs,
    );
  }
}

/**
 * Sync tier physics and entry permission to store.
 */
function syncPhysicsToStore(): void {
  const store = useD64Store.getState();
  const physics = metricsCollector.getTierPhysics();
  const tierKeys = [
    PriorityTier.COLD,
    PriorityTier.WARM,
    PriorityTier.HOT,
    PriorityTier.CRITICAL,
  ] as const;

  const physicsSnaps = tierKeys.map((tier) => ({
    tier: String(tier),
    ...physics[tier],
  }));

  store.updateTierPhysics(physicsSnaps);

  const report = runtimeHealthManager.getHealthReport();
  store.setEntryBlocked(!report.entryPermitted, report.entryBlockReason);

  // Sync deep compute symbols and discovery/decision counts to diagnostics
  const deepComputeSyms = getDeepComputeSymbols();
  const allSymbols = Object.values(store.symbols);
  const decisionCount = allSymbols.filter(
    (s) => s.discoveryMode === "DECISION",
  ).length;
  const discoveryCount = allSymbols.length - decisionCount;

  store.updateDiagnostics({
    deepComputeSymbols: deepComputeSyms,
    discoveryCount,
    decisionCount,
    unsafeReasons: report.unsafeReasons,
  });
}

/** Emit a tier promotion/demotion structured event and add to radar */
function emitTierChangeEvent(
  symbol: string,
  previousTier: PriorityTier,
  newTier: PriorityTier,
  reason: string,
): void {
  const isPromotion = newTier > previousTier;
  const store = useD64Store.getState();
  const now = Date.now();

  const _d64Event: D64Event = {
    eventId: crypto.randomUUID(),
    entityId: symbol,
    type: isPromotion ? D64EventType.TIER_PROMOTED : D64EventType.TIER_DEMOTED,
    severity: EventSeverity.INFO,
    previousValue: previousTier,
    newValue: newTier,
    timestamp: now,
    summary: `${symbol} ${isPromotion ? "promoted to" : "demoted to"} tier ${newTier}`,
    metadata: { reason },
  };

  const existing = store.symbols[symbol];
  const radarEvent: RadarEvent = {
    id: genEventId(),
    timestamp: now,
    symbol,
    eventType: "state_transition",
    description: `${symbol} ${isPromotion ? "promoted to" : "demoted to"} Tier ${newTier} (${reason})`,
    state: existing?.state ?? SymbolState.IDLE,
    coeffSnapshot: {
      entry: existing?.entryCoeff ?? 0,
      hold: existing?.holdCoeff ?? 0,
      exit: existing?.exitCoeff ?? 0,
      continuation: existing?.continuationCoeff ?? 0,
    },
  };

  if (!shouldSuppressEvent(symbol, "state_transition", now, 5_000)) {
    store.addRadarEvent(radarEvent);
    recordEventEmitted(symbol, "state_transition", now);
  }
}

/** Get CRITICAL symbols (max criticalBatchSize, for Layer 4) */
export function getCriticalSymbolsList(
  store: ReturnType<typeof useD64Store.getState>,
): string[] {
  const cacheCritical = getCriticalSymbols();
  const selected = store.selectedSymbol ? [store.selectedSymbol] : [];
  return [...new Set([...selected, ...cacheCritical])].slice(
    0,
    criticalBatchSize,
  );
}

/** Get HOT symbols for Layer 3 (max 5, excludes CRITICAL, excludes macro leaders) */
function getHotSymbols(
  store: ReturnType<typeof useD64Store.getState>,
): string[] {
  const hotStates = new Set<SymbolState>([
    SymbolState.ENTRY_NOW,
    SymbolState.IGNITION,
    SymbolState.EXPANSION_ACTIVE,
    SymbolState.CONTINUATION_BUILD,
    SymbolState.SECONDARY_IGNITION,
    SymbolState.BLOW_OFF_RISK,
  ]);

  const criticalSet = new Set(getCriticalSymbolsList(store));

  const active = Object.values(store.symbols)
    .filter(
      (s) =>
        !criticalSet.has(s.symbol) &&
        !isMacroLeader(s.symbol) &&
        hotStates.has(s.state),
    )
    .map((s) => s.symbol);

  return [...new Set([...active])].slice(0, 5);
}

/** Get WARM symbols for Layer 2 (max 15) */
function getWarmSymbols(
  store: ReturnType<typeof useD64Store.getState>,
): string[] {
  const warmStates = new Set<SymbolState>([
    SymbolState.LOADED,
    SymbolState.ARMED,
    SymbolState.ACCUMULATING,
  ]);

  const hotSyms = new Set([
    ...getHotSymbols(store),
    ...getCriticalSymbolsList(store),
  ]);

  const warm = Object.values(store.symbols)
    .filter(
      (s) =>
        !hotSyms.has(s.symbol) &&
        (warmStates.has(s.state) || s.entryCoeff >= 55),
    )
    .sort((a, b) => b.entryCoeff - a.entryCoeff)
    .slice(0, 12)
    .map((s) => s.symbol);

  const priority = PRIORITY_SYMBOLS.filter((s) => !hotSyms.has(s)).slice(0, 3);

  return [...new Set([...warm, ...priority])].slice(0, 15);
}

// ─── Completed-cycle tier runners ─────────────────────────────────────────────
// Each tier uses setTimeout (not setInterval): next run is scheduled AFTER
// the current run completes. If the guard is locked, skip and increment counter.

async function runLayer1(): Promise<void> {
  if (!engineRunning) return;

  if (tierRunning[PriorityTier.COLD]) {
    recordTierSkip(PriorityTier.COLD);
    layer1Handle = setTimeout(runLayer1, CADENCE.COLD);
    return;
  }

  tierRunning[PriorityTier.COLD] = true;
  const cycleStart = Date.now();
  metricsCollector.recordTierCycleStart(PriorityTier.COLD, cycleStart);
  runtimeHealthManager.recordTierRun(PriorityTier.COLD);

  const store = useD64Store.getState();

  try {
    let tickers: Record<string, { price: number; change24h: number }>;

    if (useMockMode) {
      tickers = generateMockTickers();
    } else {
      tickers = await fetchMultipleTickers(SYMBOL_UNIVERSE);
    }

    let hotCount = 0;
    let warmCount = 0;
    let coldCount = 0;
    let criticalCount = 0;

    const hotSymSet = new Set(getHotSymbols(store));
    const warmSymSet = new Set(getWarmSymbols(store));
    const criticalSymSet = new Set(getCriticalSymbolsList(store));

    const tickerBatch: Array<{ symbol: string; data: Partial<SymbolData> }> =
      [];

    for (const sym of SYMBOL_UNIVERSE) {
      if (tickers[sym]) {
        const existing = store.symbols[sym];
        if (
          !hotSymSet.has(sym) &&
          !warmSymSet.has(sym) &&
          !criticalSymSet.has(sym)
        ) {
          tickerBatch.push({
            symbol: sym,
            data: {
              price: tickers[sym].price,
              change24h: tickers[sym].change24h,
              lastPollAt: Date.now(),
              isStale: false,
              ...(!existing?.candles1m?.length
                ? { stateReason: "Awaiting candle data" }
                : {}),
            },
          });
        }

        const isSelected = store.selectedSymbol === sym;
        const newTier = classifyTier(
          sym,
          existing?.state ?? SymbolState.IDLE,
          existing?.entryCoeff ?? 0,
          isSelected,
        );
        setTier(sym, newTier);
        if (newTier === RuntimeClass.CRITICAL) criticalCount++;
        else if (newTier === RuntimeClass.HOT) hotCount++;
        else if (newTier === RuntimeClass.WARM) warmCount++;
        else coldCount++;
      }
    }

    if (tickerBatch.length > 0) {
      store.batchUpdateSymbols(tickerBatch);
    }

    store.updateDiagnostics({
      lastPollAt: Date.now(),
      pollLatency: Date.now() - cycleStart,
      symbolCount: SYMBOL_UNIVERSE.length,
      loopCycle: (store.diagnostics.loopCycle ?? 0) + 1,
      hotSymbols: hotCount + criticalCount,
      warmSymbols: warmCount,
      coldSymbols: coldCount,
    });
  } catch (err) {
    runtimeHealthManager.recordAdapterError(PriorityTier.COLD, String(err));
    store.updateDiagnostics({ errors: [`Layer1: ${String(err)}`] });
  } finally {
    const cycleEnd = Date.now();
    metricsCollector.recordTierCycleEnd(PriorityTier.COLD, cycleEnd);
    checkCadenceViolation(PriorityTier.COLD, CADENCE.COLD);
    syncPhysicsToStore();
    tierRunning[PriorityTier.COLD] = false;
    if (engineRunning) {
      layer1Handle = setTimeout(runLayer1, CADENCE.COLD);
    }
  }
}

async function runLayer2(): Promise<void> {
  if (!engineRunning) return;

  if (tierRunning[PriorityTier.WARM]) {
    recordTierSkip(PriorityTier.WARM);
    layer2Handle = setTimeout(runLayer2, CADENCE.WARM);
    return;
  }

  tierRunning[PriorityTier.WARM] = true;
  const cycleStart = Date.now();
  metricsCollector.recordTierCycleStart(PriorityTier.WARM, cycleStart);
  runtimeHealthManager.recordTierRun(PriorityTier.WARM);

  const store = useD64Store.getState();
  const warmSyms = getWarmSymbols(store);

  try {
    for (const sym of warmSyms) {
      try {
        await fetchAndUpdateSymbol(sym, 50, store, PriorityTier.WARM);
      } catch (err) {
        runtimeHealthManager.recordAdapterError(PriorityTier.WARM, String(err));
        store.updateDiagnostics({ errors: [`Layer2 ${sym}: ${String(err)}`] });
      }
    }
  } finally {
    const cycleEnd = Date.now();
    metricsCollector.recordTierCycleEnd(PriorityTier.WARM, cycleEnd);
    checkCadenceViolation(PriorityTier.WARM, CADENCE.WARM);
    syncPhysicsToStore();
    tierRunning[PriorityTier.WARM] = false;
    if (engineRunning) {
      layer2Handle = setTimeout(runLayer2, CADENCE.WARM);
    }
  }
}

async function runLayer3(): Promise<void> {
  if (!engineRunning) return;

  if (tierRunning[PriorityTier.HOT]) {
    recordTierSkip(PriorityTier.HOT);
    layer3Handle = setTimeout(runLayer3, CADENCE.HOT);
    return;
  }

  tierRunning[PriorityTier.HOT] = true;
  const cycleStart = Date.now();
  metricsCollector.recordTierCycleStart(PriorityTier.HOT, cycleStart);
  runtimeHealthManager.recordTierRun(PriorityTier.HOT);

  const store = useD64Store.getState();
  const hotSyms = getHotSymbols(store);

  try {
    for (const sym of hotSyms) {
      try {
        if (!useMockMode) {
          const cached = getCached(sym);
          const result = await deepCompute(sym, cached);
          if (result.candles15m && result.candles5m && result.candles1m) {
            setCached(sym, {
              price: result.price,
              flowState: result.flowState,
              divergenceState: result.divergenceState,
              computeMs: result.computeMs,
            });
          }
        }
        await fetchAndUpdateSymbol(sym, 20, store, PriorityTier.HOT);
      } catch (err) {
        runtimeHealthManager.recordAdapterError(PriorityTier.HOT, String(err));
        store.updateDiagnostics({ errors: [`Layer3 ${sym}: ${String(err)}`] });
      }
    }

    // Update stale diagnostics
    const now = Date.now();
    const allSyms = Object.values(useD64Store.getState().symbols);
    const staleSymbols = allSyms
      .filter((s) => s.lastPollAt && now - s.lastPollAt > 10000)
      .flatMap((s) => {
        const ageMs = now - s.lastPollAt;
        return [
          { symbol: s.symbol, field: "15m", ageMs },
          { symbol: s.symbol, field: "5m", ageMs },
          { symbol: s.symbol, field: "1m", ageMs },
        ];
      });

    const lowReliability = allSyms
      .filter((s) => s.entryComponents?.reliability < 60)
      .map((s) => ({
        symbol: s.symbol,
        reason: "Candle data incomplete",
        reliabilityScore: s.entryComponents?.reliability ?? 0,
      }));

    useD64Store.getState().updateDiagnostics({
      staleSymbols,
      lowReliabilitySymbols: lowReliability,
      totalEvents: useD64Store.getState().radarEvents.length,
    });
  } finally {
    const cycleEnd = Date.now();
    metricsCollector.recordTierCycleEnd(PriorityTier.HOT, cycleEnd);
    checkCadenceViolation(PriorityTier.HOT, CADENCE.HOT);

    // Feed HOT tier metrics to RuntimeHealthManager for unsafeReasons evaluation
    const hotPhysics = metricsCollector.getTierPhysics()[PriorityTier.HOT];
    const hotSyms = getHotSymbols(useD64Store.getState());
    const hotStaleCount = hotSyms.filter((sym) => {
      const s = useD64Store.getState().symbols[sym];
      return s?.isStale === true;
    }).length;
    runtimeHealthManager.recordTierMetrics(PriorityTier.HOT, {
      actualCadenceMs: hotPhysics.actualCadenceMs,
      avgComputeMs: hotPhysics.avgComputeTimeMs,
      skippedCyclesInWindow: hotPhysics.skippedCycles,
      staleCriticalCount: 0,
      hotTierTotal: hotSyms.length,
      staleHotCount: hotStaleCount,
    });

    syncPhysicsToStore();
    tierRunning[PriorityTier.HOT] = false;
    if (engineRunning) {
      layer3Handle = setTimeout(runLayer3, CADENCE.HOT);
    }
  }
}

async function runLayer4(): Promise<void> {
  if (!engineRunning) return;

  if (tierRunning[PriorityTier.CRITICAL]) {
    recordTierSkip(PriorityTier.CRITICAL);
    layer4Handle = setTimeout(runLayer4, CADENCE.CRITICAL);
    return;
  }

  tierRunning[PriorityTier.CRITICAL] = true;
  const cycleStart = Date.now();
  metricsCollector.recordTierCycleStart(PriorityTier.CRITICAL, cycleStart);
  runtimeHealthManager.recordTierRun(PriorityTier.CRITICAL);

  const store = useD64Store.getState();
  const criticalSyms = getCriticalSymbolsList(store);

  try {
    if (criticalSyms.length > 0) {
      for (const sym of criticalSyms) {
        try {
          if (!useMockMode) {
            const cached = getCached(sym);
            const result = await deepCompute(sym, cached);
            if (result.price) {
              setCached(sym, {
                price: result.price,
                flowState: result.flowState,
                divergenceState: result.divergenceState,
                computeMs: result.computeMs,
              });
            }
          }
          await fetchAndUpdateSymbol(sym, 20, store, PriorityTier.CRITICAL);
          setPriorityTier(sym, PriorityTier.CRITICAL);
        } catch (err) {
          runtimeHealthManager.recordAdapterError(
            PriorityTier.CRITICAL,
            String(err),
          );
          store.updateDiagnostics({
            errors: [`Layer4 ${sym}: ${String(err)}`],
          });
        }
      }
    }

    runtimeHealthManager.checkHealth();
  } finally {
    const cycleEnd = Date.now();
    const computeMs = cycleEnd - cycleStart;
    metricsCollector.recordTierCycleEnd(PriorityTier.CRITICAL, cycleEnd);
    metricsCollector.recordCompute(PriorityTier.CRITICAL, computeMs);

    // Adaptive batch size: if compute > 200ms, reduce by 1 (floor 1)
    if (computeMs > 200 && criticalBatchSize > 1) {
      criticalBatchSize = Math.max(1, criticalBatchSize - 1);
      console.warn(
        `[CRITICAL] Compute exceeded 200ms (${computeMs}ms) — reducing batch to ${criticalBatchSize}`,
      );
    }

    checkCadenceViolation(PriorityTier.CRITICAL, CADENCE.CRITICAL);

    // Feed CRITICAL tier metrics to RuntimeHealthManager for unsafeReasons evaluation
    const critPhysics =
      metricsCollector.getTierPhysics()[PriorityTier.CRITICAL];
    const critSyms = getCriticalSymbolsList(useD64Store.getState());
    const staleCriticalCount = critSyms.filter((sym) => {
      const s = useD64Store.getState().symbols[sym];
      if (!s) return false;
      // CRITICAL stale threshold: freshness > 1s
      return s.lastPollAt > 0 && Date.now() - s.lastPollAt > 1_000;
    }).length;
    runtimeHealthManager.recordTierMetrics(PriorityTier.CRITICAL, {
      actualCadenceMs: critPhysics.actualCadenceMs,
      avgComputeMs: critPhysics.avgComputeTimeMs,
      skippedCyclesInWindow: critPhysics.skippedCycles,
      staleCriticalCount,
      hotTierTotal: 0,
      staleHotCount: 0,
    });

    syncPhysicsToStore();
    tierRunning[PriorityTier.CRITICAL] = false;
    if (engineRunning) {
      layer4Handle = setTimeout(runLayer4, CADENCE.CRITICAL);
    }
  }
}

// ─── Engine lifecycle ──────────────────────────────────────────────────────────

export const pollingEngine = {
  start() {
    if (engineRunning) return;
    engineRunning = true;

    // Reset per-tier guards and skip counters
    for (const tier of [
      PriorityTier.COLD,
      PriorityTier.WARM,
      PriorityTier.HOT,
      PriorityTier.CRITICAL,
    ] as PriorityTier[]) {
      tierRunning[tier] = false;
      tierSkips[tier] = [];
    }
    criticalBatchSize = 3;

    const store = useD64Store.getState();
    store.initSymbols(SYMBOL_UNIVERSE);
    store.setIsPolling(true);
    store.setPollingError(null);

    // Subscribe to runtimeHealthManager events — emit to radar feed
    runtimeHealthManager.onEvent((event) => {
      const radarEvent: RadarEvent = {
        id: genEventId(),
        timestamp: event.timestamp,
        symbol: event.entityId,
        eventType: "runtime_degraded",
        description: event.summary,
        state: SymbolState.IDLE,
        coeffSnapshot: { entry: 0, hold: 0, exit: 0, continuation: 0 },
      };
      useD64Store.getState().addRadarEvent(radarEvent);
      // Sync entry blocking state immediately on runtime health event
      const report = runtimeHealthManager.getHealthReport();
      useD64Store
        .getState()
        .setEntryBlocked(!report.entryPermitted, report.entryBlockReason);
    });

    // Test real API first — then start completed-cycle tiers
    fetch(
      `${import.meta.env.VITE_BINANCE_BASE ?? "https://fapi.binance.com"}/fapi/v1/ping`,
      { signal: AbortSignal.timeout(3000) },
    )
      .then(() => {
        useMockMode = false;
        store.setIsMockMode(false);
      })
      .catch(() => {
        useMockMode = true;
        store.setIsMockMode(true);
        store.setPollingError(
          "Using simulation mode (Binance API not reachable)",
        );
      })
      .finally(() => {
        // Start all tiers via completed-cycle setTimeout.
        // Layer 4 starts 100ms offset to avoid launch burst.
        runLayer1();
        runLayer2();
        runLayer3();
        layer4Handle = setTimeout(runLayer4, 100);
      });
  },

  stop() {
    engineRunning = false;

    if (layer1Handle) clearTimeout(layer1Handle);
    if (layer2Handle) clearTimeout(layer2Handle);
    if (layer3Handle) clearTimeout(layer3Handle);
    if (layer4Handle) clearTimeout(layer4Handle);
    layer1Handle = null;
    layer2Handle = null;
    layer3Handle = null;
    layer4Handle = null;

    if (uiFlushTimer) {
      clearTimeout(uiFlushTimer);
      uiFlushTimer = null;
    }

    useD64Store.getState().setIsPolling(false);
  },

  get isMockMode() {
    return useMockMode;
  },
};

// Re-export for consumers that need access to cache utilities
export { getAllCached };
