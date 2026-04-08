export enum SymbolState {
  IDLE = "IDLE",
  BUILDING = "BUILDING",
  COMPRESSING = "COMPRESSING",
  ACCUMULATING = "ACCUMULATING",
  LOADED = "LOADED",
  ARMED = "ARMED",
  ENTRY_NOW = "ENTRY_NOW",
  IGNITION = "IGNITION",
  EXPANSION_ACTIVE = "EXPANSION_ACTIVE",
  CONTINUATION_BUILD = "CONTINUATION_BUILD",
  SECONDARY_IGNITION = "SECONDARY_IGNITION",
  // PARABOLIC removed — mapped to BLOW_OFF_RISK
  BLOW_OFF_RISK = "BLOW_OFF_RISK",
  EXHAUST_RISK = "EXHAUST_RISK",
  EXIT_PRESSURE = "EXIT_PRESSURE",
  EXIT_NOW = "EXIT_NOW",
  INVALIDATED = "INVALIDATED",
}

export enum RuntimeClass {
  HOT = "HOT",
  WARM = "WARM",
  COLD = "COLD",
  CRITICAL = "CRITICAL",
}

// 4-tier priority system — maps to RuntimeClass but numeric for ordering/comparison
export enum PriorityTier {
  COLD = 0,
  WARM = 1,
  HOT = 2,
  CRITICAL = 3,
}

export enum RuntimeHealth {
  HEALTHY = "HEALTHY",
  MINOR_STALENESS = "MINOR_STALENESS",
  DEGRADED = "DEGRADED",
  UNSAFE = "UNSAFE",
}

export enum FlowState {
  FLOW_CONFIRMS = "FLOW_CONFIRMS",
  FLOW_NEUTRAL = "FLOW_NEUTRAL",
  FLOW_WEAKENS = "FLOW_WEAKENS",
  FLOW_EXHAUSTS = "FLOW_EXHAUSTS",
  FLOW_REVERSING = "FLOW_REVERSING",
}

export enum DivergenceState {
  NONE = "NONE",
  BULLISH_WEAK = "BULLISH_WEAK",
  BULLISH_MEDIUM = "BULLISH_MEDIUM",
  BULLISH_STRONG = "BULLISH_STRONG",
  BEARISH_WEAK = "BEARISH_WEAK",
  BEARISH_MEDIUM = "BEARISH_MEDIUM",
  BEARISH_STRONG = "BEARISH_STRONG",
}

export enum Action {
  IGNORE = "IGNORE",
  WATCH = "WATCH",
  PREPARE = "PREPARE",
  AWAIT_TRIGGER = "AWAIT_TRIGGER",
  ENTRY_NOW = "ENTRY_NOW",
}

export enum PostEntryAction {
  HOLD = "HOLD",
  HOLD_AGGRESSIVELY = "HOLD_AGGRESSIVELY",
  MONITOR_CONTINUATION = "MONITOR_CONTINUATION",
  MONITOR_EXHAUSTION = "MONITOR_EXHAUSTION",
  EXIT_PRESSURE = "EXIT_PRESSURE",
  EXIT_NOW = "EXIT_NOW",
}

export enum D64Group {
  CONTEXT = "CONTEXT",
  ACTIVATION = "ACTIVATION",
  EXECUTION = "EXECUTION",
  RELIABILITY = "RELIABILITY",
}

// ─── Canonical Action Permission ──────────────────────────────────────────────

/** Unified action permission — pre-entry actions + post-entry actions */
export type ActionPermission =
  | Action
  | PostEntryAction
  | "BLOCK_ENTRY"
  | "ESCALATE"
  | "REDUCE";

/** Discovery vs Decision mode — a symbol enters DECISION only when it meets relevance thresholds */
export type DiscoveryMode = "DISCOVERY" | "DECISION";

// ─── EventBus ────────────────────────────────────────────────────────────────

export enum EventSeverity {
  INFO = "info",
  WARNING = "warning",
  CRITICAL = "critical",
}

export enum D64EventType {
  STATE_CHANGED = "state_changed",
  BLOCKER_CHANGED = "blocker_changed",
  PERMISSION_CHANGED = "permission_changed",
  RELIABILITY_CHANGED = "reliability_changed",
  PRIORITY_CHANGED = "priority_changed",
  RUNTIME_DEGRADED = "runtime_degraded",
  RUNTIME_RESTORED = "runtime_restored",
  TIER_PROMOTED = "tier_promoted",
  TIER_DEMOTED = "tier_demoted",
  COEFFICIENT_BAND_CHANGED = "coefficient_band_changed",
  ACTIONABILITY_CHANGED = "actionability_changed",
  SLOT_ALLOCATED = "slot_allocated",
  SLOT_RELEASED = "slot_released",
}

export interface D64Event {
  eventId: string;
  entityId: string;
  type: D64EventType;
  severity: EventSeverity;
  previousValue: unknown;
  newValue: unknown;
  timestamp: number;
  summary: string;
  metadata: Record<string, unknown>;
}

// ─── Adapter Compute Interfaces ───────────────────────────────────────────────

export interface TierComputeResult {
  symbol: string;
  computeTier: PriorityTier;
  price?: number;
  basicPressure?: number;
  flowState?: FlowState;
  divergenceState?: DivergenceState;
  entryCoefficient?: number;
  holdCoefficient?: number;
  exitCoefficient?: number;
  continuationCoefficient?: number;
  blowOffRisk?: number;
  /** Candles returned by deepCompute for use by pollingEngine coefficient logic */
  candles15m?: Candle[];
  candles5m?: Candle[];
  candles1m?: Candle[];
  computedAt: number;
  /** Duration of compute in ms */
  computeMs: number;
}

export type AdapterComputeInterface = {
  lightCompute(
    symbol: string,
    normalized: Partial<SymbolData>,
  ): Promise<TierComputeResult>;
  standardCompute(
    symbol: string,
    normalized: Partial<SymbolData>,
  ): Promise<TierComputeResult>;
  deepCompute(
    symbol: string,
    normalized: Partial<SymbolData>,
  ): Promise<TierComputeResult>;
};

// ─── Symbol Universe Registry ─────────────────────────────────────────────────

export interface SymbolRegistryEntry {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  isActive: boolean;
  currentTier: PriorityTier;
  lastComputeAt: number;
  freshnessMs: number;
  errorCount: number;
}

export interface SymbolUniverseStats {
  totalSymbols: number;
  tierCounts: Record<PriorityTier, number>;
  staleCount: number;
  errorCount: number;
  lastDiscoveryAt: number;
}

// ─── Metrics ──────────────────────────────────────────────────────────────────

export interface TierMetrics {
  tier: PriorityTier;
  symbolCount: number;
  avgComputeMs: number;
  totalComputes: number;
  eventsEmitted: number;
  cacheHits: number;
  cacheMisses: number;
}

export interface RuntimeMetrics {
  collectedAt: number;
  tierMetrics: Record<PriorityTier, TierMetrics>;
  totalEventsEmitted: number;
  eventSpamSuppressed: number;
  avgUiFlushMs: number;
  localPersistWrites: number;
}

// ─── Watchlist ────────────────────────────────────────────────────────────────

export interface WatchlistEntry {
  symbol: string;
  addedAt: number;
  /** Minimum tier override — symbol will never fall below this tier */
  forceTier: PriorityTier;
  notes?: string;
}

// ─── Local Snapshot Store ─────────────────────────────────────────────────────

/** Lightweight per-symbol snapshot for local persistence */
export interface SymbolSnapshot {
  symbol: string;
  lastState: SymbolState;
  lastCoefficients: {
    entry: number;
    hold: number;
    exit: number;
    continuation: number;
  };
  lastPrice: number;
  lastPriority: PriorityTier;
  lastRuntimeHealth: RuntimeHealth;
  snapshotAt: number;
  freshnessMs: number;
}

export interface LocalSnapshot {
  selectedSymbol: string | null;
  symbolSnapshots: Record<string, SymbolSnapshot>;
  /** Last 100 structured events */
  recentEventFeed: D64Event[];
  recentTopBoards: {
    pressure: string[];
    actionable: string[];
    continuation: string[];
  };
  runtimeHealthSnapshot: RuntimeHealth;
  watchlist: WatchlistEntry[];
  savedAt: number;
}

// ─── Core Data Structures ─────────────────────────────────────────────────────

export interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
}

export interface EntryComponents {
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  bullishDivergence: number;
  moveWorthTrading: number;
  invalidationClarity: number;
  reliability: number;
  blockerPenalty: number;
  total: number;
}

export interface HoldComponents {
  expansionHealth: number;
  orderflowPersistence: number;
  structureIntegrity5m: number;
  pullbackQuality: number;
  volumeContinuation: number;
  recovery1m: number;
  reliability: number;
  trendPersistence15m: number;
  exhaustionPenalty: number;
  bearishDivergencePenalty: number;
  total: number;
}

export interface ExitComponents {
  bearishDivergenceRisk: number;
  flowWeakeningRisk: number;
  failureToContinueRisk: number;
  triggerFailureRisk1m: number;
  structureDamage5m: number;
  blowOffRisk: number;
  reliabilityRisk: number;
  total: number;
  /** Count of active exhaustion signals (0-7) */
  clusterStrength: number;
  /** Names of active exit cluster signals */
  clusterSignals: string[];
}

export interface ContinuationComponents {
  structureHoldQuality: number;
  breakoutAcceptanceQuality: number;
  pullbackHealth: number;
  orderflowPersistence: number;
  volumeContinuation: number;
  recoveryStrength: number;
  higherLowIntegrity5m: number;
  reliability: number;
  bearishDivergencePenalty: number;
  total: number;
}

export interface PositionData {
  entryPrice: number;
  entryTime: number;
  entryState: SymbolState;
  initialSL: number;
  tp1: number;
  tp2: number;
  currentPL: number;
}

export interface SymbolData {
  symbol: string;
  price: number;
  change24h: number;
  state: SymbolState;
  prevState: SymbolState | null;
  stateReason: string;
  stateChangedAt: number;
  action: Action;
  postEntryAction: PostEntryAction | null;
  entryComponents: EntryComponents;
  holdComponents: HoldComponents;
  exitComponents: ExitComponents;
  continuationComponents: ContinuationComponents;
  entryCoeff: number;
  holdCoeff: number;
  exitCoeff: number;
  continuationCoeff: number;
  blowOffRisk: number;
  flowState: FlowState;
  divergenceState: DivergenceState;
  candles15m: Candle[];
  candles5m: Candle[];
  candles1m: Candle[];
  lastUpdated: number;
  isStale: boolean;
  // Freshness & cache fields
  lastPollAt: number;
  lastMeaningfulUpdateAt: number;
  staleAfterMs: number;
  runtimeClass: RuntimeClass;
  runtimeHealth: RuntimeHealth;
  // State stabilization fields
  stateHeldSinceMs: number;
  stateConfirmedAt: number;
  transitionCooldownUntilMs: number;
  // Radar event de-dup fields
  lastEmittedEventType: string | null;
  lastEmittedEventAt: number;
  position?: PositionData;
  trailingSL?: number;
  // v2: Pseudo-backend runtime fields
  priorityTier?: PriorityTier;
  recomputeVersion?: number;
  lastMeaningfulChangeAt?: number;
  recentEventHashes?: string[];
  /** Duration of last compute pass in ms */
  computeMs?: number;
  // LOADED discipline fields
  /** If true, this LOADED state was granted via reversal override (PATH B) */
  reversalLoaded?: boolean;
  /** Reason why current state was blocked or qualified (e.g. 'Compression too weak') */
  blockerReason?: string | null;
  // v3: Canonical packet protocol fields
  /** Whether this symbol is in DISCOVERY (light scan) or DECISION (full D64 logic) mode */
  discoveryMode?: DiscoveryMode;
  /** Unsafe-for-action reasons derived from runtime health at the ACTION stage */
  unsafeReasons?: string[];
  // v4: Data pipeline fields
  /** Explicit data completeness state — replaces silent REL 0 */
  dataState?: DataState;
  /** Full data gate result with per-timeframe breakdown and exclusion flags */
  dataGateResult?: DataGateResult;
  /** Timestamp when dataState last changed */
  lastDataStateChangeAt?: number;
  /** Prior cycle snapshot for improving-asymmetry gate (Pressure Candidates) */
  priorCycleValues?: PriorCycleValues;
  /** Composite release rank result — drives board ordering for release candidates */
  releaseRank?: ReleaseRankResult;
}

export interface RadarEvent {
  id: string;
  timestamp: number;
  symbol: string;
  eventType:
    | "state_transition"
    | "ignition_confirmed"
    | "continuation_build"
    | "secondary_ignition"
    | "blow_off_risk"
    | "flow_confirm"
    | "divergence_detected"
    | "exhaustion_warning"
    | "exit_signal"
    | "entry_signal"
    | "runtime_degraded"
    | "runtime_restored";
  description: string;
  state: SymbolState;
  prevState?: SymbolState;
  coeffSnapshot: {
    entry: number;
    hold: number;
    exit: number;
    continuation: number;
  };
}

export interface DiagnosticsData {
  lastPollAt: number;
  pollLatency: number;
  symbolCount: number;
  totalEvents: number;
  loopCycle: number;
  hotSymbols: number;
  warmSymbols: number;
  coldSymbols: number;
  staleSymbols: { symbol: string; field: string; ageMs: number }[];
  lowReliabilitySymbols: {
    symbol: string;
    reason: string;
    reliabilityScore: number;
  }[];
  stateOscillations: { symbol: string; transitions: number }[];
  coefficientConflicts: { symbol: string; reason: string }[];
  errors: string[];
  // v2: Runtime metrics
  metrics?: RuntimeMetrics;
  // v3: Completed-cycle physics — one entry per tier
  diagnosticPhysics?: TierPhysicsSnapshot[];
  // Entry permission (driven by RuntimeHealthManager)
  entryBlocked?: boolean;
  entryBlockReason?: string;
  // v4: Canonical packet protocol observability
  /** Symbols currently running deepCompute (Stage 3+ of pipeline) */
  deepComputeSymbols?: string[];
  /** Count of symbols currently in DISCOVERY mode */
  discoveryCount?: number;
  /** Count of symbols currently in DECISION mode */
  decisionCount?: number;
  /** Concurrent unsafe reasons from RuntimeHealthManager — drives entry blocking */
  unsafeReasons?: string[];
}

/** Serializable TierPhysics for store/diagnostics (avoids importing metricsCollector in types). */
export interface TierPhysicsSnapshot {
  tier: string;
  targetCadenceMs: number;
  actualCadenceMs: number;
  avgComputeTimeMs: number;
  skippedCycles: number;
  backlogDepth: number;
  lastRunAt: number;
}

export interface D64Store {
  symbols: Record<string, SymbolData>;
  radarEvents: RadarEvent[];
  diagnostics: DiagnosticsData;
  selectedSymbol: string | null;
  isPolling: boolean;
  pollingError: string | null;
}

// ─── Canonical Packet Protocol ────────────────────────────────────────────────
// Defines the typed stage-by-stage flow:
// INGRESS → NORMALIZED → DIMENSION → GROUP → CANONICAL → STABILIZED → ACTION → EGRESS

/** Pipeline stage identifiers */
export type PacketStage =
  | "INGRESS"
  | "NORMALIZED"
  | "DIMENSION"
  | "GROUP"
  | "CANONICAL"
  | "STABILIZED"
  | "ACTION"
  | "EGRESS";

/** Metadata shared by all packets regardless of stage */
export interface BasePacketMeta {
  /** Symbol identifier */
  entityId: string;
  /** Unique ID per pipeline run */
  packetId: string;
  /** Wall-clock time when this stage was entered */
  timestamp: number;
  /** Stage this packet was produced by */
  sourceStage: PacketStage;
  /** Stage this packet is destined for */
  targetStage: PacketStage;
  /** Which priority tier is running this pipeline */
  priorityTier: PriorityTier;
  /** Age of underlying data at this stage (ms) */
  freshnessMs: number;
  /** Accumulated compute time across all stages so far (ms) */
  computeTimeMs: number;
  /** When this pipeline run started (performance.now()) */
  pipelineStartMs: number;
}

// ─── Stage 1: INGRESS ─────────────────────────────────────────────────────────

/** Raw transport payload arriving from the data source */
export interface IngressRawPayload {
  price?: number;
  candles15m?: Candle[];
  candles5m?: Candle[];
  candles1m?: Candle[];
}

export interface IngressPacket extends BasePacketMeta {
  sourceStage: "INGRESS";
  targetStage: "NORMALIZED";
  rawPayload: IngressRawPayload;
  sourceType: "ticker" | "candles" | "combined";
  receivedAt: number;
  valid: boolean;
  rejectionReason?: string;
}

// ─── Stage 2: NORMALIZED ─────────────────────────────────────────────────────

export interface NormalizedPacket extends BasePacketMeta {
  sourceStage: "NORMALIZED";
  targetStage: "DIMENSION";
  price: number;
  candles15m: Candle[];
  candles5m: Candle[];
  candles1m: Candle[];
  flowState: FlowState;
  divergenceState: DivergenceState;
  lastMeaningfulUpdateAt: number;
  staleFlag: boolean;
  runtimeClass: RuntimeClass;
}

/**
 * Accumulated pipeline data that flows through all stages.
 * Carried in every packet from DIMENSION onwards so each stage
 * can access candles, flow, and divergence without illegal type intersections.
 */
export interface PipelineAccumulator {
  price: number;
  candles15m: Candle[];
  candles5m: Candle[];
  candles1m: Candle[];
  flowState: FlowState;
  divergenceState: DivergenceState;
  lastMeaningfulUpdateAt: number;
  staleFlag: boolean;
  runtimeClass: RuntimeClass;
}

// ─── Stage 3: DIMENSION ──────────────────────────────────────────────────────

export interface DimensionPacket extends BasePacketMeta, PipelineAccumulator {
  sourceStage: "DIMENSION";
  targetStage: "GROUP";
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  bullishDivergence: number;
  bearishDivergencePenalty: number;
  moveWorthTrading: boolean;
  invalidationClarity: number;
}

// ─── Stage 4: GROUP ───────────────────────────────────────────────────────────

export interface GroupPacket extends BasePacketMeta, PipelineAccumulator {
  sourceStage: "GROUP";
  targetStage: "CANONICAL";
  // Dimension scores carried forward
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  // Group synthesis
  contextGroup: number;
  activationGroup: number;
  executionGroup: number;
  reliabilityGroup: number;
  blowOffRisk: number;
  entryComponents: EntryComponents;
  holdComponents: HoldComponents;
  continuationComponents: ContinuationComponents;
  exitComponents: ExitComponents;
}

// ─── Stage 5: CANONICAL ──────────────────────────────────────────────────────

export interface CanonicalPacket extends BasePacketMeta, PipelineAccumulator {
  sourceStage: "CANONICAL";
  targetStage: "STABILIZED";
  // Group data carried forward
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  contextGroup: number;
  activationGroup: number;
  executionGroup: number;
  reliabilityGroup: number;
  entryComponents: EntryComponents;
  holdComponents: HoldComponents;
  continuationComponents: ContinuationComponents;
  exitComponents: ExitComponents;
  // Canonical outputs
  entryCoeff: number;
  holdCoeff: number;
  continuationCoeff: number;
  exitCoeff: number;
  blowOffRisk: number;
  state: SymbolState;
  permission: ActionPermission;
  mainBlocker: string | null;
  nextUnlockCondition: string | null;
  reliability: number;
  priority: PriorityTier;
  urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}

// ─── Stage 6: STABILIZED ─────────────────────────────────────────────────────

export interface StabilizedPacket extends BasePacketMeta, PipelineAccumulator {
  sourceStage: "STABILIZED";
  targetStage: "ACTION";
  // All accumulated fields
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  contextGroup: number;
  activationGroup: number;
  executionGroup: number;
  reliabilityGroup: number;
  entryComponents: EntryComponents;
  holdComponents: HoldComponents;
  continuationComponents: ContinuationComponents;
  exitComponents: ExitComponents;
  entryCoeff: number;
  holdCoeff: number;
  continuationCoeff: number;
  exitCoeff: number;
  blowOffRisk: number;
  state: SymbolState;
  permission: ActionPermission;
  mainBlocker: string | null;
  nextUnlockCondition: string | null;
  reliability: number;
  priority: PriorityTier;
  urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  // Stabilization additions
  stabilizedState: SymbolState;
  previousState: SymbolState;
  stateChangedAt: number;
  stabilizationApplied: boolean;
  stabilizationReason: string | null;
}

// ─── Stage 7: ACTION ─────────────────────────────────────────────────────────

export interface ActionPacket extends BasePacketMeta, PipelineAccumulator {
  sourceStage: "ACTION";
  targetStage: "EGRESS";
  // All accumulated fields
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  contextGroup: number;
  activationGroup: number;
  executionGroup: number;
  reliabilityGroup: number;
  entryComponents: EntryComponents;
  holdComponents: HoldComponents;
  continuationComponents: ContinuationComponents;
  exitComponents: ExitComponents;
  entryCoeff: number;
  holdCoeff: number;
  continuationCoeff: number;
  exitCoeff: number;
  blowOffRisk: number;
  state: SymbolState;
  permission: ActionPermission;
  mainBlocker: string | null;
  nextUnlockCondition: string | null;
  reliability: number;
  priority: PriorityTier;
  urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  stabilizedState: SymbolState;
  previousState: SymbolState;
  stateChangedAt: number;
  stabilizationApplied: boolean;
  stabilizationReason: string | null;
  // Action additions
  nextBestAction: string;
  actionLabel: string;
  entryBlocked: boolean;
  entryBlockReason: string | null;
  runtimeHealthClass: RuntimeHealth;
  unsafeReasons: string[];
  reliabilityCap: number;
}

// ─── Stage 8: EGRESS ─────────────────────────────────────────────────────────

export interface EgressPacket extends BasePacketMeta, PipelineAccumulator {
  sourceStage: "EGRESS";
  targetStage: "EGRESS";
  // All accumulated fields
  context15m: number;
  accumulation5m: number;
  compression5m: number;
  trigger1m: number;
  orderflowConfirm: number;
  contextGroup: number;
  activationGroup: number;
  executionGroup: number;
  reliabilityGroup: number;
  entryComponents: EntryComponents;
  holdComponents: HoldComponents;
  continuationComponents: ContinuationComponents;
  exitComponents: ExitComponents;
  entryCoeff: number;
  holdCoeff: number;
  continuationCoeff: number;
  exitCoeff: number;
  blowOffRisk: number;
  state: SymbolState;
  permission: ActionPermission;
  mainBlocker: string | null;
  nextUnlockCondition: string | null;
  reliability: number;
  priority: PriorityTier;
  urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  stabilizedState: SymbolState;
  previousState: SymbolState;
  stateChangedAt: number;
  stabilizationApplied: boolean;
  stabilizationReason: string | null;
  nextBestAction: string;
  actionLabel: string;
  entryBlocked: boolean;
  entryBlockReason: string | null;
  runtimeHealthClass: RuntimeHealth;
  unsafeReasons: string[];
  reliabilityCap: number;
  // Egress additions
  discoveryMode: DiscoveryMode;
  tierChanged: boolean;
  previousTier: PriorityTier | null;
  emitToUI: boolean;
  emitReason: string | null;
  events: D64Event[];
  // Action mapping (from state machine)
  action: Action;
  postEntryAction: PostEntryAction | null;
  stateReason: string;
  trailingSL?: number;
}

// ─── Data Pipeline: DataState ─────────────────────────────────────────────────

/**
 * Explicit per-symbol data completeness state.
 * Replaces silent REL 0 with a structured, explainable data health class.
 */
export enum DataState {
  /** All timeframes empty — initial fetch has not yet completed */
  DATA_BOOTSTRAPPING = "DATA_BOOTSTRAPPING",
  /** Some timeframes are missing or below minimum candle count */
  DATA_PARTIAL = "DATA_PARTIAL",
  /** All required timeframes meet minimum candle count — data is usable */
  DATA_READY = "DATA_READY",
  /** Was previously DATA_READY, but one or more timeframes have become incomplete or stale */
  DATA_DEGRADED = "DATA_DEGRADED",
  /** Data is older than the tier-appropriate stale threshold */
  DATA_STALE = "DATA_STALE",
}

// ─── Timeframe Readiness ──────────────────────────────────────────────────────

/**
 * Per-timeframe completeness tracking.
 * Tracks both a boolean readiness flag and the raw candle count
 * so ranking gates can make informed decisions per timeframe.
 */
export interface TimeframeReadiness {
  /** Whether 15m candle count meets minimum context requirement */
  tf15m: boolean;
  /** Whether 5m candle count meets minimum setup requirement */
  tf5m: boolean;
  /** Whether 1m candle count meets minimum trigger requirement */
  tf1m: boolean;
  /** Current count of available 15m candles */
  tf15mCount: number;
  /** Current count of available 5m candles */
  tf5mCount: number;
  /** Current count of available 1m candles */
  tf1mCount: number;
}

// ─── Data Gate Result ─────────────────────────────────────────────────────────

/**
 * Result of the data completeness gate check for a symbol.
 * If the gate fails, the symbol is excluded from full release ranking and actionable.
 * The reason field provides an explicit, human-readable explanation
 * (e.g. "candle data incomplete", "bootstrap incomplete", "stale timeframe", "missing trigger timeframe").
 */
export interface DataGateResult {
  /** Whether the symbol passed the data completeness gate */
  passed: boolean;
  /** The DataState that caused this result */
  state: DataState;
  /**
   * Explicit reason for failure or pass.
   * Examples: "candle data incomplete", "bootstrap incomplete",
   * "stale timeframe: 1m", "missing trigger timeframe", "all timeframes ready"
   */
  reason: string;
  /** If true, symbol is excluded from full ReleaseRank and board ranking */
  excludedFromRanking: boolean;
  /** If true, symbol cannot enter the Actionable tier */
  excludedFromActionable: boolean;
  /** Per-timeframe completeness detail */
  timeframeReadiness: TimeframeReadiness;
}

// ─── Prior Cycle Values ───────────────────────────────────────────────────────

/**
 * Snapshot of key improving-asymmetry values from the prior compute cycle.
 * Used by the Pressure Candidates gate to detect whether a BUILDING/COMPRESSING symbol
 * is improving meaningfully before allowing it onto the board.
 */
export interface PriorCycleValues {
  /** Trigger 1m score from the previous cycle (0–100) */
  trigger1m: number;
  /** Compression 5m score from the previous cycle (0–100) */
  compression5m: number;
  /** Accumulation 5m score from the previous cycle (0–100) */
  accumulation5m: number;
  /** Asymmetry score from the previous cycle (0–100) */
  asymmetryScore: number;
  /** Continuation potential from the previous cycle (0–100) */
  continuationPotential: number;
  /** Timestamp when these prior values were captured */
  updatedAt: number;
}

// ─── Release Rank ─────────────────────────────────────────────────────────────

/**
 * Individual factor inputs to the composite ReleaseRank formula.
 * Each input is a normalized 0–100 score representing one dimension
 * of release quality. The formula weights these into a final ReleaseRank score.
 */
export interface ReleaseRankInputs {
  /** Estimated upside asymmetry: risk/reward potential of the release move */
  asymmetryScore: number;
  /** Quality of buy-side accumulation structure (5m) */
  accumulationQuality: number;
  /** Quality of price compression / energy build (5m) */
  compressionQuality: number;
  /** How close the symbol is to an active trigger / ignition condition (1m) */
  triggerProximity: number;
  /** Whether the expected move size is worth trading */
  moveWorthTradingScore: number;
  /** Probability and quality of a continuation leg after initial release */
  continuationPotential: number;
  /** Available expansion room above current price before major resistance */
  roomToExpand: number;
  /** Penalty for being too early (not yet building) — higher = more timely */
  notTooLateScore: number;
  /** Penalty for being too spent (already extended) — higher = not yet exhausted */
  notTooSpentScore: number;
  /** Reliability of data and compute quality for this symbol (0–100) */
  reliability: number;
  /**
   * Penalty applied when data gate fails or DataState is not DATA_READY.
   * Value between 0 (no penalty) and 1 (full exclusion — score set to 0).
   */
  dataStatePenalty: number;
}

/**
 * Final composite ReleaseRank result for a symbol.
 * The score drives board ranking for release candidates.
 * cappedBy is non-null when a gate (e.g. data incompleteness, runtime unsafe) has
 * artificially capped the score below the formula result.
 */
export interface ReleaseRankResult {
  /** Final weighted composite score (0–100) */
  score: number;
  /** The individual inputs that produced this score */
  inputs: ReleaseRankInputs;
  /**
   * Non-null if score was capped by an external gate.
   * Examples: "DATA_PARTIAL", "DATA_STALE", "RUNTIME_UNSAFE", "MACRO_LEADER_PENALTY"
   */
  cappedBy: string | null;
}
