/**
 * Normalized in-memory symbol cache.
 * Provides tier classification, freshness tracking, and change detection.
 * The engine updates this cache first; the store is only written on meaningful changes.
 */

import type { PriorCycleValues, SymbolData } from "../types/d64";
import {
  PriorityTier,
  RuntimeClass,
  RuntimeHealth,
  SymbolState,
} from "../types/d64";
import { MACRO_LEADER_COHORT, isMacroLeader } from "./metricsCollector";
import { runtimeHealthManager } from "./runtimeHealthManager";

// Stale thresholds per tier (ms)
const STALE_AFTER: Record<RuntimeClass, number> = {
  [RuntimeClass.CRITICAL]: 5_000,
  [RuntimeClass.HOT]: 10_000,
  [RuntimeClass.WARM]: 20_000,
  [RuntimeClass.COLD]: 45_000,
};

// States that qualify a symbol as CRITICAL tier
const CRITICAL_STATES = new Set<SymbolState>([
  SymbolState.EXHAUST_RISK,
  SymbolState.EXIT_NOW,
]);

// States that qualify a symbol as HOT
const HOT_STATES = new Set<SymbolState>([
  SymbolState.ENTRY_NOW,
  SymbolState.IGNITION,
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
  SymbolState.BLOW_OFF_RISK,
  SymbolState.EXIT_PRESSURE,
]);

// States that qualify a symbol as WARM
const WARM_STATES = new Set<SymbolState>([
  SymbolState.LOADED,
  SymbolState.ARMED,
  SymbolState.ACCUMULATING,
]);

// Cache entries (partial SymbolData + meta)
const cache = new Map<string, Partial<SymbolData>>();

/** Initialize a symbol in cache if not already present */
function ensure(symbol: string): Partial<SymbolData> {
  if (!cache.has(symbol)) {
    cache.set(symbol, {
      symbol,
      runtimeClass: RuntimeClass.COLD,
      priorityTier: PriorityTier.COLD,
      runtimeHealth: RuntimeHealth.HEALTHY,
      lastPollAt: 0,
      lastMeaningfulUpdateAt: 0,
      staleAfterMs: STALE_AFTER[RuntimeClass.COLD],
      isStale: false,
      lastEmittedEventType: null,
      lastEmittedEventAt: 0,
      stateHeldSinceMs: 0,
      stateConfirmedAt: 0,
      transitionCooldownUntilMs: 0,
    });
  }
  return cache.get(symbol)!;
}

/** Map PriorityTier → RuntimeClass (for backward compat) */
function tierToRuntimeClass(tier: PriorityTier): RuntimeClass {
  if (tier === PriorityTier.CRITICAL) return RuntimeClass.CRITICAL;
  if (tier === PriorityTier.HOT) return RuntimeClass.HOT;
  if (tier === PriorityTier.WARM) return RuntimeClass.WARM;
  return RuntimeClass.COLD;
}

/** Map RuntimeClass → PriorityTier */
function runtimeClassToTier(rc: RuntimeClass): PriorityTier {
  if (rc === RuntimeClass.CRITICAL) return PriorityTier.CRITICAL;
  if (rc === RuntimeClass.HOT) return PriorityTier.HOT;
  if (rc === RuntimeClass.WARM) return PriorityTier.WARM;
  return PriorityTier.COLD;
}

/** Get cached entry for a symbol */
export function getCached(symbol: string): Partial<SymbolData> {
  return ensure(symbol);
}

/** Apply a partial update to the cache */
export function setCached(symbol: string, data: Partial<SymbolData>): void {
  const existing = ensure(symbol);
  cache.set(symbol, { ...existing, ...data });
}

/** Update freshness timestamp and stale flag */
export function updateFreshness(symbol: string): void {
  const entry = ensure(symbol);
  const now = Date.now();
  const staleAfterMs = entry.staleAfterMs ?? STALE_AFTER[RuntimeClass.COLD];
  const lastPoll = entry.lastPollAt ?? 0;
  const isStale = lastPoll > 0 && now - lastPoll > staleAfterMs;
  cache.set(symbol, { ...entry, lastPollAt: now, isStale });
}

/**
 * Classify symbol into 4-tier PriorityTier.
 * CRITICAL: selected symbol OR exhaustion/exit state.
 * HOT: active post-ignition states.
 * WARM: setup/near-entry states OR entryCoeff >= 55.
 * COLD: everything else.
 */
export function classifyTier(
  symbol: string,
  state: SymbolState,
  entryCoeff: number,
  isSelected: boolean,
): RuntimeClass {
  const tier = classifyPriorityTier(symbol, state, entryCoeff, isSelected);
  return tierToRuntimeClass(tier);
}

/** 4-tier PriorityTier classification */
export function classifyPriorityTier(
  symbol: string,
  state: SymbolState,
  entryCoeff: number,
  isSelected: boolean,
): PriorityTier {
  // Macro leaders (BTC/ETH/BNB/SOL) only go CRITICAL if explicitly selected by operator.
  // They never get promoted to HOT/CRITICAL via standard release scoring alone.
  if (isMacroLeader(symbol)) {
    if (isSelected) return PriorityTier.CRITICAL;
    if (CRITICAL_STATES.has(state)) return PriorityTier.WARM; // demote to WARM max
    if (HOT_STATES.has(state)) return PriorityTier.WARM;
    if (WARM_STATES.has(state) || entryCoeff >= 55) return PriorityTier.WARM;
    return PriorityTier.COLD;
  }

  if (isSelected || CRITICAL_STATES.has(state)) return PriorityTier.CRITICAL;
  if (HOT_STATES.has(state)) return PriorityTier.HOT;
  if (WARM_STATES.has(state) || entryCoeff >= 55) return PriorityTier.WARM;
  return PriorityTier.COLD;
}

/** Update the tier for a symbol using RuntimeClass (backward compat) */
export function setTier(symbol: string, tier: RuntimeClass): void {
  const entry = ensure(symbol);
  const priorityTier = runtimeClassToTier(tier);
  cache.set(symbol, {
    ...entry,
    runtimeClass: tier,
    priorityTier,
    staleAfterMs: STALE_AFTER[tier],
  });
}

/** Update the tier for a symbol using PriorityTier (preferred) */
export function setPriorityTier(symbol: string, tier: PriorityTier): void {
  const entry = ensure(symbol);
  const rc = tierToRuntimeClass(tier);
  cache.set(symbol, {
    ...entry,
    runtimeClass: rc,
    priorityTier: tier,
    staleAfterMs: STALE_AFTER[rc],
  });
}

/** Get all symbols currently in CRITICAL tier */
export function getCriticalSymbols(): string[] {
  const result: string[] = [];
  for (const [sym, entry] of cache) {
    if (
      entry.priorityTier === PriorityTier.CRITICAL ||
      entry.runtimeClass === RuntimeClass.CRITICAL
    ) {
      result.push(sym);
    }
  }
  return result;
}

/** Derive runtime health from staleness age */
export function computeRuntimeHealth(
  symbol: string,
  now: number,
): RuntimeHealth {
  const entry = ensure(symbol);
  const lastPoll = entry.lastPollAt ?? 0;
  if (lastPoll === 0) return RuntimeHealth.DEGRADED;
  const ageMs = now - lastPoll;
  const staleAfterMs = entry.staleAfterMs ?? STALE_AFTER[RuntimeClass.COLD];
  if (ageMs < staleAfterMs * 0.5) return RuntimeHealth.HEALTHY;
  if (ageMs < staleAfterMs) return RuntimeHealth.MINOR_STALENESS;
  if (ageMs < staleAfterMs * 2) return RuntimeHealth.DEGRADED;
  return RuntimeHealth.UNSAFE;
}

/**
 * Cap reliability score based on runtime health.
 * Forwards to runtimeHealthManager for consistency across the engine.
 */
export function capReliability(raw: number, health: RuntimeHealth): number {
  return runtimeHealthManager.capReliability(raw, health);
}

/** Get all HOT symbols from current store symbols */
export function getHotSymbols(
  symbols: Record<string, Partial<SymbolData>>,
  selectedSymbol: string | null,
): string[] {
  const hot: string[] = [];
  if (selectedSymbol) hot.push(selectedSymbol);
  for (const [sym, data] of Object.entries(symbols)) {
    if (sym === selectedSymbol) continue;
    if (data.state && HOT_STATES.has(data.state)) hot.push(sym);
  }
  return [...new Set(hot)].slice(0, 5);
}

/** Get top WARM symbols by entryCoeff */
export function getWarmSymbols(
  symbols: Record<string, Partial<SymbolData>>,
  selectedSymbol: string | null,
  limit = 15,
): string[] {
  return Object.values(symbols)
    .filter(
      (s) =>
        s.symbol &&
        s.symbol !== selectedSymbol &&
        s.state &&
        WARM_STATES.has(s.state),
    )
    .sort((a, b) => (b.entryCoeff ?? 0) - (a.entryCoeff ?? 0))
    .slice(0, limit)
    .map((s) => s.symbol!);
}

/** Detect whether a new coefficient value crossed a semantic band boundary */
export function crossedBand(prev: number, next: number): boolean {
  const band = (v: number) => {
    if (v < 40) return 0;
    if (v < 60) return 1;
    if (v < 75) return 2;
    return 3;
  };
  return band(prev) !== band(next);
}

/** Check if same event should be suppressed (spam filter) */
export function shouldSuppressEvent(
  symbol: string,
  eventType: string,
  now: number,
  suppressWindowMs = 8_000,
): boolean {
  const entry = ensure(symbol);
  if (!entry.lastEmittedEventType) return false;
  return (
    entry.lastEmittedEventType === eventType &&
    now - (entry.lastEmittedEventAt ?? 0) < suppressWindowMs
  );
}

/** Record that an event was emitted */
export function recordEventEmitted(
  symbol: string,
  eventType: string,
  now: number,
): void {
  const entry = ensure(symbol);
  cache.set(symbol, {
    ...entry,
    lastEmittedEventType: eventType,
    lastEmittedEventAt: now,
  });
}

/** Get all symbols in cache */
export function getAllCached(): Map<string, Partial<SymbolData>> {
  return cache;
}

/** Clear the entire cache (used on engine stop/restart) */
export function clearCache(): void {
  cache.clear();
}

/**
 * Select macro context data for BTC/ETH/BNB/SOL.
 * Returns their cached entry for regime/permission context display.
 * These are separated from release candidates.
 */
export function selectMacroContextData(): Partial<SymbolData>[] {
  return MACRO_LEADER_COHORT.map((sym) => ({ symbol: sym, ...ensure(sym) }));
}

/**
 * Select top release candidates — filters out macro leaders.
 * Sorted by releaseRank.score descending (falls back to entryCoeff if no rank yet).
 */
export function selectTopReleaseCandidates(
  symbols: Record<string, Partial<SymbolData>>,
  limit = 20,
): Partial<SymbolData>[] {
  return Object.values(symbols)
    .filter((s) => s.symbol && !isMacroLeader(s.symbol))
    .sort((a, b) => {
      const ra = a.releaseRank?.score ?? a.entryCoeff ?? 0;
      const rb = b.releaseRank?.score ?? b.entryCoeff ?? 0;
      return rb - ra;
    })
    .slice(0, limit);
}

/**
 * Snapshot prior-cycle improving-asymmetry values for a symbol.
 * Called at the END of each recompute cycle so the NEXT cycle can compare.
 *
 * @param symbol              - symbol identifier
 * @param trigger1m           - current trigger1m score (0–100)
 * @param compression5m       - current compression5m score (0–100)
 * @param accumulation5m      - current accumulation5m score (0–100)
 * @param asymmetryScore      - current asymmetry score from ReleaseRank inputs (0–100)
 * @param continuationPotential - current continuation potential (0–100)
 */
export function updatePriorCycleValues(
  symbol: string,
  trigger1m: number,
  compression5m: number,
  accumulation5m: number,
  asymmetryScore: number,
  continuationPotential: number,
): void {
  const entry = ensure(symbol);
  const priorCycleValues: PriorCycleValues = {
    trigger1m,
    compression5m,
    accumulation5m,
    asymmetryScore,
    continuationPotential,
    updatedAt: Date.now(),
  };
  cache.set(symbol, { ...entry, priorCycleValues });
}
