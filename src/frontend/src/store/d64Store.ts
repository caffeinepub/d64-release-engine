import { create } from "zustand";
import type {
  DiagnosticsData,
  RadarEvent,
  SymbolData,
  TierPhysicsSnapshot,
} from "../types/d64";
import {
  Action,
  DivergenceState,
  FlowState,
  RuntimeClass,
  RuntimeHealth,
  SymbolState,
} from "../types/d64";

const defaultDiagnostics: DiagnosticsData = {
  lastPollAt: 0,
  pollLatency: 0,
  symbolCount: 0,
  totalEvents: 0,
  loopCycle: 0,
  hotSymbols: 0,
  warmSymbols: 0,
  coldSymbols: 0,
  staleSymbols: [],
  lowReliabilitySymbols: [],
  stateOscillations: [],
  coefficientConflicts: [],
  errors: [],
  diagnosticPhysics: [],
  entryBlocked: false,
  entryBlockReason: "",
  unsafeReasons: [],
};

const emptyEntry = {
  context15m: 0,
  accumulation5m: 0,
  compression5m: 0,
  trigger1m: 0,
  orderflowConfirm: 0,
  bullishDivergence: 0,
  moveWorthTrading: 0,
  invalidationClarity: 0,
  reliability: 0,
  blockerPenalty: 0,
  total: 0,
};

const emptyHold = {
  expansionHealth: 0,
  orderflowPersistence: 0,
  structureIntegrity5m: 0,
  pullbackQuality: 0,
  volumeContinuation: 0,
  recovery1m: 0,
  reliability: 0,
  trendPersistence15m: 0,
  exhaustionPenalty: 0,
  bearishDivergencePenalty: 0,
  total: 0,
};

const emptyExit = {
  bearishDivergenceRisk: 0,
  flowWeakeningRisk: 0,
  failureToContinueRisk: 0,
  triggerFailureRisk1m: 0,
  structureDamage5m: 0,
  blowOffRisk: 0,
  reliabilityRisk: 0,
  total: 0,
  clusterStrength: 0,
  clusterSignals: [] as string[],
};

const emptyContinuation = {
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

function makeDefaultSymbol(symbol: string): SymbolData {
  const now = Date.now();
  return {
    symbol,
    price: 0,
    change24h: 0,
    state: SymbolState.IDLE,
    prevState: null,
    stateReason: "Initializing...",
    stateChangedAt: now,
    action: Action.IGNORE,
    postEntryAction: null,
    entryComponents: { ...emptyEntry },
    holdComponents: { ...emptyHold },
    exitComponents: { ...emptyExit },
    continuationComponents: { ...emptyContinuation },
    entryCoeff: 0,
    holdCoeff: 0,
    exitCoeff: 0,
    continuationCoeff: 0,
    blowOffRisk: 0,
    flowState: FlowState.FLOW_NEUTRAL,
    divergenceState: DivergenceState.NONE,
    candles15m: [],
    candles5m: [],
    candles1m: [],
    lastUpdated: 0,
    isStale: false,
    lastPollAt: 0,
    lastMeaningfulUpdateAt: 0,
    staleAfterMs: 45_000,
    runtimeClass: RuntimeClass.COLD,
    runtimeHealth: RuntimeHealth.HEALTHY,
    stateHeldSinceMs: now,
    stateConfirmedAt: 0,
    transitionCooldownUntilMs: 0,
    lastEmittedEventType: null,
    lastEmittedEventAt: 0,
  };
}

interface D64StoreState {
  symbols: Record<string, SymbolData>;
  radarEvents: RadarEvent[];
  diagnostics: DiagnosticsData;
  selectedSymbol: string | null;
  isPolling: boolean;
  isMockMode: boolean;
  pollingError: string | null;

  // Completed-cycle physics — one entry per tier, updated each cycle
  diagnosticPhysics: TierPhysicsSnapshot[];
  // Entry permission gated by RuntimeHealthManager
  entryBlocked: boolean;
  entryBlockReason: string;

  initSymbols: (symbols: string[]) => void;
  updateSymbol: (symbol: string, data: Partial<SymbolData>) => void;
  batchUpdateSymbols: (
    updates: Array<{ symbol: string; data: Partial<SymbolData> }>,
  ) => void;
  updateRuntimeHealth: (
    symbol: string,
    healthFields: Pick<
      SymbolData,
      "runtimeClass" | "runtimeHealth" | "isStale" | "lastPollAt"
    >,
  ) => void;
  addRadarEvent: (event: RadarEvent) => void;
  setSelectedSymbol: (symbol: string | null) => void;
  setPollingError: (error: string | null) => void;
  setIsPolling: (val: boolean) => void;
  setIsMockMode: (val: boolean) => void;
  updateDiagnostics: (data: Partial<DiagnosticsData>) => void;
  clearErrors: () => void;
  restoreFromCache: (
    selectedSymbol: string | null,
    radarEvents: RadarEvent[],
  ) => void;
  /** Update completed-cycle tier physics (called by pollingEngine after each tier cycle). */
  updateTierPhysics: (physics: TierPhysicsSnapshot[]) => void;
  /** Update entry permission state driven by RuntimeHealthManager. */
  setEntryBlocked: (blocked: boolean, reason: string | null) => void;
}

export const useD64Store = create<D64StoreState>((set, get) => ({
  symbols: {},
  radarEvents: [],
  diagnostics: defaultDiagnostics,
  selectedSymbol: null,
  isPolling: false,
  isMockMode: false,
  pollingError: null,
  diagnosticPhysics: [],
  entryBlocked: false,
  entryBlockReason: "",

  initSymbols(symbols) {
    const initial: Record<string, SymbolData> = {};
    for (const sym of symbols) {
      initial[sym] = makeDefaultSymbol(sym);
    }
    set({ symbols: initial });
  },

  updateSymbol(symbol, data) {
    set((state) => ({
      symbols: {
        ...state.symbols,
        [symbol]: {
          ...(state.symbols[symbol] ?? makeDefaultSymbol(symbol)),
          ...data,
        },
      },
    }));
  },

  /** Batch update multiple symbols in a single setState call — prevents multiple re-renders */
  batchUpdateSymbols(updates) {
    if (updates.length === 0) return;
    set((state) => {
      const nextSymbols = { ...state.symbols };
      for (const { symbol, data } of updates) {
        nextSymbols[symbol] = {
          ...(nextSymbols[symbol] ?? makeDefaultSymbol(symbol)),
          ...data,
        };
      }
      return { symbols: nextSymbols };
    });
  },

  /** Update only freshness/health fields — avoids re-rendering coefficient displays */
  updateRuntimeHealth(symbol, healthFields) {
    set((state) => {
      const existing = state.symbols[symbol];
      if (!existing) return state;
      return {
        symbols: {
          ...state.symbols,
          [symbol]: { ...existing, ...healthFields },
        },
      };
    });
  },

  addRadarEvent(event) {
    set((state) => {
      // De-duplicate: suppress if last event for same symbol is identical type within 8s
      const recent = state.radarEvents.find(
        (e) =>
          e.symbol === event.symbol &&
          e.eventType === event.eventType &&
          event.timestamp - e.timestamp < 8_000,
      );
      if (recent) return state;

      return {
        radarEvents: [event, ...state.radarEvents].slice(0, 100),
      };
    });
  },

  setSelectedSymbol(symbol) {
    set({ selectedSymbol: symbol });
  },

  setPollingError(error) {
    set({ pollingError: error });
  },

  setIsPolling(val) {
    set({ isPolling: val });
  },

  setIsMockMode(val) {
    set({ isMockMode: val });
  },

  updateDiagnostics(data) {
    set((state) => ({
      diagnostics: {
        ...state.diagnostics,
        ...data,
        errors: data.errors
          ? [...data.errors, ...state.diagnostics.errors].slice(0, 20)
          : state.diagnostics.errors,
      },
    }));
  },

  clearErrors() {
    set((state) => ({
      diagnostics: { ...state.diagnostics, errors: [] },
    }));
  },

  restoreFromCache(selectedSymbol, radarEvents) {
    const current = get();
    set({
      selectedSymbol: selectedSymbol ?? current.selectedSymbol,
      // Prepend persisted events but deduplicate by id
      radarEvents: [
        ...radarEvents.filter(
          (e) => !current.radarEvents.some((r) => r.id === e.id),
        ),
        ...current.radarEvents,
      ].slice(0, 100),
    });
  },

  updateTierPhysics(physics) {
    set({ diagnosticPhysics: physics });
  },

  setEntryBlocked(blocked, reason) {
    set({ entryBlocked: blocked, entryBlockReason: reason ?? "" });
  },
}));
