import { MOCK_SEED_PRICES, SYMBOL_UNIVERSE } from "../data/symbolUniverse";
import type { Candle } from "../types/d64";
import { DivergenceState, FlowState, SymbolState } from "../types/d64";

// ============================================================
// Mock data generator for dev/preview (CORS bypass)
// ============================================================

interface SymbolMockState {
  price: number;
  change24h: number;
  trendBias: number; // -1 to 1, positive = bullish
  stateCycle: number; // 0-100, drives state progression
  statePhase: "building" | "ignition" | "expansion" | "exhaustion";
  phaseProgress: number;
}

const mockStates = new Map<string, SymbolMockState>();

function initMockState(symbol: string): SymbolMockState {
  const base = MOCK_SEED_PRICES[symbol] ?? 1;
  return {
    price: base * (0.97 + Math.random() * 0.06),
    change24h: (Math.random() - 0.4) * 8,
    trendBias: Math.random() * 2 - 1,
    stateCycle: Math.random() * 100,
    statePhase: "building",
    phaseProgress: Math.random() * 100,
  };
}

export function getMockTickers(): Record<
  string,
  { price: number; change24h: number }
> {
  const result: Record<string, { price: number; change24h: number }> = {};
  for (const symbol of SYMBOL_UNIVERSE) {
    if (!mockStates.has(symbol)) {
      mockStates.set(symbol, initMockState(symbol));
    }
    const state = mockStates.get(symbol)!;

    // Evolve price with trend bias
    const volatility = state.price * 0.002;
    const drift = state.trendBias * volatility * 0.3;
    state.price = Math.max(
      state.price * 0.001,
      state.price + drift + (Math.random() - 0.5) * volatility,
    );
    state.change24h = state.change24h * 0.99 + (Math.random() - 0.45) * 0.3;

    // Evolve trend bias slowly
    state.trendBias = Math.max(
      -1,
      Math.min(1, state.trendBias + (Math.random() - 0.5) * 0.1),
    );

    // Phase progression
    state.phaseProgress += Math.random() * 2;
    if (state.phaseProgress >= 100) {
      state.phaseProgress = 0;
      const phases: SymbolMockState["statePhase"][] = [
        "building",
        "ignition",
        "expansion",
        "exhaustion",
      ];
      const currentIdx = phases.indexOf(state.statePhase);
      state.statePhase = phases[(currentIdx + 1) % phases.length];
      // Reset trend bias on new phase
      if (state.statePhase === "building")
        state.trendBias = -0.3 + Math.random() * 0.6;
      if (state.statePhase === "ignition")
        state.trendBias = 0.5 + Math.random() * 0.5;
      if (state.statePhase === "expansion")
        state.trendBias = 0.3 + Math.random() * 0.5;
      if (state.statePhase === "exhaustion")
        state.trendBias = -0.5 + Math.random() * 0.3;
    }

    result[symbol] = { price: state.price, change24h: state.change24h };
  }
  return result;
}

function generateMockCandles(
  symbol: string,
  interval: string,
  count: number,
): Candle[] {
  const base = MOCK_SEED_PRICES[symbol] ?? 1;
  const mockState = mockStates.get(symbol) ?? initMockState(symbol);

  const intervalMs: Record<string, number> = {
    "15m": 15 * 60 * 1000,
    "5m": 5 * 60 * 1000,
    "1m": 60 * 1000,
  };
  const ms = intervalMs[interval] ?? 60 * 1000;

  const volatilityMap: Record<string, number> = {
    "15m": 0.006,
    "5m": 0.003,
    "1m": 0.0015,
  };
  const vol = volatilityMap[interval] ?? 0.002;

  const candles: Candle[] = [];
  let price = base;
  const now = Date.now();

  for (let i = count; i >= 0; i--) {
    const openTime = now - i * ms;
    const bias =
      mockState.statePhase === "expansion"
        ? 0.6
        : mockState.statePhase === "ignition"
          ? 0.7
          : mockState.statePhase === "exhaustion"
            ? 0.35
            : 0.48;

    const open = price;
    const change =
      (Math.random() < bias ? 1 : -1) * Math.random() * vol * price;
    const close = Math.max(price * 0.98, price + change);
    const high = Math.max(open, close) * (1 + Math.random() * vol * 0.5);
    const low = Math.min(open, close) * (1 - Math.random() * vol * 0.5);
    const volume =
      base * (50 + Math.random() * 150) * (1 + Math.abs(change / price) * 20);

    candles.push({
      openTime,
      open,
      high,
      low,
      close,
      volume,
      closeTime: openTime + ms - 1,
    });
    price = close;
  }
  return candles;
}

export function getMockCandles(
  symbol: string,
  interval: string,
  limit: number,
): Candle[] {
  return generateMockCandles(symbol, interval, limit);
}

export function getMockFlowState(symbol: string): FlowState {
  const state = mockStates.get(symbol);
  if (!state) return FlowState.FLOW_NEUTRAL;
  switch (state.statePhase) {
    case "ignition":
      return FlowState.FLOW_CONFIRMS;
    case "expansion":
      return state.phaseProgress < 60
        ? FlowState.FLOW_CONFIRMS
        : FlowState.FLOW_NEUTRAL;
    case "exhaustion":
      return state.phaseProgress < 50
        ? FlowState.FLOW_WEAKENS
        : FlowState.FLOW_EXHAUSTS;
    default:
      return FlowState.FLOW_NEUTRAL;
  }
}

export function getMockDivergenceState(symbol: string): DivergenceState {
  const state = mockStates.get(symbol);
  if (!state) return DivergenceState.NONE;
  if (state.statePhase === "ignition" && Math.random() > 0.6)
    return DivergenceState.BULLISH_WEAK;
  if (state.statePhase === "exhaustion" && state.phaseProgress > 60)
    return DivergenceState.BEARISH_MEDIUM;
  if (state.statePhase === "exhaustion" && state.phaseProgress > 80)
    return DivergenceState.BEARISH_STRONG;
  return DivergenceState.NONE;
}

export function getPhaseForState(
  symbol: string,
): SymbolMockState["statePhase"] {
  return mockStates.get(symbol)?.statePhase ?? "building";
}

export function getMockEntryCoeffApprox(symbol: string): number {
  const state = mockStates.get(symbol);
  if (!state) return 30;
  switch (state.statePhase) {
    case "building":
      return 30 + state.phaseProgress * 0.3;
    case "ignition":
      return 75 + state.phaseProgress * 0.2;
    case "expansion":
      return 60 + (1 - state.phaseProgress / 100) * 20;
    case "exhaustion":
      return Math.max(20, 60 - state.phaseProgress * 0.4);
  }
}

export function getMockSymbolState(symbol: string): SymbolState {
  const approx = getMockEntryCoeffApprox(symbol);
  const phase = getPhaseForState(symbol);
  if (phase === "ignition" && approx > 85) return SymbolState.IGNITION;
  if (phase === "expansion") return SymbolState.EXPANSION_ACTIVE;
  if (phase === "exhaustion") return SymbolState.EXHAUST_RISK;
  if (approx >= 90) return SymbolState.ENTRY_NOW;
  if (approx >= 80) return SymbolState.ARMED;
  if (approx >= 70) return SymbolState.LOADED;
  if (approx >= 60) return SymbolState.ACCUMULATING;
  if (approx >= 50) return SymbolState.COMPRESSING;
  if (approx >= 40) return SymbolState.BUILDING;
  return SymbolState.IDLE;
}
