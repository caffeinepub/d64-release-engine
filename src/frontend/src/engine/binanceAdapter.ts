import type {
  Candle,
  DivergenceState as DivergenceStateType,
  FlowState as FlowStateType,
  TierComputeResult,
} from "../types/d64";
import {
  DivergenceState,
  FlowState,
  PriorityTier,
  SymbolState,
} from "../types/d64";
import type { SymbolData } from "../types/d64";

export const BINANCE_BASE = "https://fapi.binance.com";

// ─── Candle Fetching ──────────────────────────────────────────────────────────

export async function fetchCandles(
  symbol: string,
  interval: string,
  limit = 100,
): Promise<Candle[]> {
  const res = await fetch(
    `${BINANCE_BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
  );
  if (!res.ok)
    throw new Error(`fetchCandles ${symbol} ${interval}: ${res.status}`);
  const data = (await res.json()) as [
    number,
    string,
    string,
    string,
    string,
    string,
    number,
    ...unknown[],
  ][];
  return data.map((k) => ({
    openTime: k[0],
    open: Number.parseFloat(k[1]),
    high: Number.parseFloat(k[2]),
    low: Number.parseFloat(k[3]),
    close: Number.parseFloat(k[4]),
    volume: Number.parseFloat(k[5]),
    closeTime: k[6],
  }));
}

// ─── Ticker Fetching ──────────────────────────────────────────────────────────

export async function fetchTickerPrice(
  symbol: string,
): Promise<{ price: number; change24h: number }> {
  const res = await fetch(
    `${BINANCE_BASE}/fapi/v1/ticker/24hr?symbol=${symbol}`,
  );
  if (!res.ok) throw new Error(`fetchTickerPrice ${symbol}: ${res.status}`);
  const data = (await res.json()) as {
    lastPrice: string;
    priceChangePercent: string;
  };
  return {
    price: Number.parseFloat(data.lastPrice),
    change24h: Number.parseFloat(data.priceChangePercent),
  };
}

interface TickerRaw {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
}

export async function fetchMultipleTickers(
  symbols: string[],
): Promise<Record<string, { price: number; change24h: number }>> {
  const res = await fetch(`${BINANCE_BASE}/fapi/v1/ticker/24hr`);
  if (!res.ok) throw new Error(`fetchMultipleTickers: ${res.status}`);
  const data = (await res.json()) as TickerRaw[];
  const symbolSet = new Set(symbols);
  const result: Record<string, { price: number; change24h: number }> = {};
  for (const t of data) {
    if (symbolSet.has(t.symbol)) {
      result[t.symbol] = {
        price: Number.parseFloat(t.lastPrice),
        change24h: Number.parseFloat(t.priceChangePercent),
      };
    }
  }
  return result;
}

// ─── Flow & Divergence ────────────────────────────────────────────────────────

export function computeFlowState(candles1m: Candle[]): FlowStateType {
  if (candles1m.length < 5) return FlowState.FLOW_NEUTRAL;
  const last10 = candles1m.slice(-10);
  let bullCount = 0;
  let bullVol = 0;
  let bearVol = 0;

  for (const c of last10) {
    if (c.close > c.open) {
      bullCount++;
      bullVol += c.volume;
    } else {
      bearVol += c.volume;
    }
  }
  const bearCount = last10.length - bullCount;

  const last3 = candles1m.slice(-3);
  const last3AllBear = last3.every((c) => c.close < c.open);
  const last3LargeBodies = last3.every((c) => {
    const body = Math.abs(c.close - c.open);
    const range = c.high - c.low;
    return range > 0 && body / range > 0.6;
  });

  if (bearCount >= 8) return FlowState.FLOW_REVERSING;
  if (last3AllBear && last3LargeBodies) return FlowState.FLOW_EXHAUSTS;
  if (bullCount >= 7 && bullVol > bearVol * 1.5) return FlowState.FLOW_CONFIRMS;
  if (bullCount >= 6) return FlowState.FLOW_NEUTRAL;
  if (bullCount <= 4) {
    const vols = last10.map((c) => c.volume);
    const firstHalf = vols.slice(0, 5).reduce((s, v) => s + v, 0);
    const secondHalf = vols.slice(5).reduce((s, v) => s + v, 0);
    if (secondHalf < firstHalf * 0.8) return FlowState.FLOW_WEAKENS;
  }
  return FlowState.FLOW_NEUTRAL;
}

export function computeDivergenceState(
  candles5m: Candle[],
  candles1m: Candle[],
): DivergenceStateType {
  if (candles1m.length < 6 || candles5m.length < 6) return DivergenceState.NONE;

  const last6_1m = candles1m.slice(-6);
  const last6_5m = candles5m.slice(-6);

  const priceUp1m = last6_1m[5].close > last6_1m[0].close;

  const bodies1m = last6_1m.map((c) => Math.abs(c.close - c.open));
  const earlyBodies = bodies1m.slice(0, 3).reduce((s, v) => s + v, 0) / 3;
  const lateBodies = bodies1m.slice(3).reduce((s, v) => s + v, 0) / 3;

  const bodies5m = last6_5m.map((c) => Math.abs(c.close - c.open));
  const earlyBodies5m = bodies5m.slice(0, 3).reduce((s, v) => s + v, 0) / 3;
  const lateBodies5m = bodies5m.slice(3).reduce((s, v) => s + v, 0) / 3;

  const vols1m = last6_1m.map((c) => c.volume);
  const earlyVol = vols1m.slice(0, 3).reduce((s, v) => s + v, 0) / 3;
  const lateVol = vols1m.slice(3).reduce((s, v) => s + v, 0) / 3;

  if (priceUp1m) {
    const bodyShrink1m = earlyBodies > 0 && lateBodies / earlyBodies < 0.6;
    const bodyShrink5m =
      earlyBodies5m > 0 && lateBodies5m / earlyBodies5m < 0.6;
    const volFalling = earlyVol > 0 && lateVol / earlyVol < 0.7;

    if (bodyShrink1m && bodyShrink5m && volFalling)
      return DivergenceState.BEARISH_STRONG;
    if (bodyShrink1m && bodyShrink5m) return DivergenceState.BEARISH_MEDIUM;
    if (bodyShrink1m) return DivergenceState.BEARISH_WEAK;
  } else {
    const bodyGrow1m = earlyBodies > 0 && lateBodies / earlyBodies > 1.4;
    const bodyGrow5m = earlyBodies5m > 0 && lateBodies5m / earlyBodies5m > 1.4;

    if (bodyGrow1m && bodyGrow5m) return DivergenceState.BULLISH_STRONG;
    if (bodyGrow1m) return DivergenceState.BULLISH_WEAK;
  }

  return DivergenceState.NONE;
}

// ─── Trailing SL ──────────────────────────────────────────────────────────────

export function computeTrailingSL(
  state: SymbolState,
  candles1m: Candle[],
  candles5m: Candle[],
  entryPrice: number,
): number {
  switch (state) {
    case SymbolState.IGNITION: {
      const last3 = candles1m.slice(-3);
      return last3.length
        ? Math.min(...last3.map((c) => c.low))
        : entryPrice * 0.99;
    }
    case SymbolState.EXPANSION_ACTIVE: {
      const last3 = candles5m.slice(-3);
      return last3.length
        ? Math.min(...last3.map((c) => c.low))
        : entryPrice * 0.98;
    }
    case SymbolState.BLOW_OFF_RISK: {
      const last5 = candles1m.slice(-5);
      return last5.length
        ? Math.min(...last5.map((c) => c.low))
        : entryPrice * 0.995;
    }
    case SymbolState.EXHAUST_RISK: {
      const last2 = candles1m.slice(-2);
      return last2.length
        ? Math.min(...last2.map((c) => c.low))
        : entryPrice * 0.995;
    }
    default:
      return entryPrice * 0.99;
  }
}

// ─── Mock Candle Generator ────────────────────────────────────────────────────

function generateMockCandles(count: number, basePrice: number): Candle[] {
  const candles: Candle[] = [];
  let price = basePrice;
  const now = Date.now();
  for (let i = count; i > 0; i--) {
    const drift = (Math.random() - 0.48) * price * 0.003;
    const open = price;
    const close = price + drift;
    const high = Math.max(open, close) * (1 + Math.random() * 0.002);
    const low = Math.min(open, close) * (1 - Math.random() * 0.002);
    const volume = 50 + Math.random() * 200;
    candles.push({
      openTime: now - i * 60_000,
      open,
      high,
      low,
      close,
      volume,
      closeTime: now - i * 60_000 + 59_999,
    });
    price = close;
  }
  return candles;
}

// ─── Ticker With Timeout Helper ───────────────────────────────────────────────

async function fetchTickerWithTimeout(
  symbol: string,
  timeoutMs: number,
): Promise<{ price: number; change24h: number }> {
  return Promise.race([
    fetchTickerPrice(symbol),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("ticker timeout")), timeoutMs),
    ),
  ]);
}

// ─── Simple MA Helper ─────────────────────────────────────────────────────────

function simpleMa(candles: Candle[], period: number): number {
  const slice = candles.slice(-period);
  if (slice.length === 0) return 0;
  return slice.reduce((s, c) => s + c.close, 0) / slice.length;
}

// ─── Tier-Aware Compute Methods ───────────────────────────────────────────────

/**
 * COLD tier — cheapest compute. Uses only cached/ticker price.
 * No candle fetch, no flow, no divergence, no coefficients.
 */
export async function lightCompute(
  symbol: string,
  normalized: Partial<SymbolData>,
): Promise<TierComputeResult> {
  const t0 = performance.now();
  const computedAt = Date.now();

  let price = normalized.price ?? 0;
  let basicPressure = normalized.change24h ?? 0;

  if (price <= 0) {
    try {
      const ticker = await fetchTickerWithTimeout(symbol, 2000);
      price = ticker.price;
      basicPressure = ticker.change24h;
    } catch {
      // In mock/offline mode — generate a plausible price
      price = 100 + Math.random() * 900;
      basicPressure = (Math.random() - 0.4) * 20;
    }
  }

  return {
    symbol,
    computeTier: PriorityTier.COLD,
    price,
    basicPressure,
    computedAt,
    computeMs: performance.now() - t0,
  };
}

/**
 * WARM tier — moderate compute.
 * Fetches 1m candles (30), computes flowState, estimates basic divergence vs MA.
 * Does NOT run full coefficient computation.
 */
export async function standardCompute(
  symbol: string,
  normalized: Partial<SymbolData>,
): Promise<TierComputeResult> {
  const t0 = performance.now();
  const computedAt = Date.now();

  let price = normalized.price ?? 0;
  let candles1m: Candle[];

  try {
    candles1m = await fetchCandles(symbol, "1m", 30);
    if (candles1m.length > 0) {
      price = candles1m[candles1m.length - 1].close;
    }
  } catch {
    // Mock fallback
    price = price > 0 ? price : 100 + Math.random() * 900;
    candles1m = generateMockCandles(30, price);
  }

  const flowState = computeFlowState(candles1m);

  // Basic divergence estimate: price vs MA(10)
  const ma10 = simpleMa(candles1m, 10);
  let divergenceState: DivergenceStateType = DivergenceState.NONE;
  if (ma10 > 0) {
    const pct = (price - ma10) / ma10;
    if (pct > 0.015) divergenceState = DivergenceState.BEARISH_WEAK;
    else if (pct < -0.015) divergenceState = DivergenceState.BULLISH_WEAK;
  }

  return {
    symbol,
    computeTier: PriorityTier.WARM,
    price,
    flowState,
    divergenceState,
    computedAt,
    computeMs: performance.now() - t0,
  };
}

/**
 * HOT/CRITICAL tier — full compute.
 * Fetches 15m (50), 5m (50), 1m (30) candles.
 * Computes flowState + full divergenceState.
 * Returns raw candles so pollingEngine can run coefficient computation.
 */
export async function deepCompute(
  symbol: string,
  normalized: Partial<SymbolData>,
): Promise<TierComputeResult> {
  const t0 = performance.now();
  const computedAt = Date.now();

  let price = normalized.price ?? 0;
  let candles15m: Candle[];
  let candles5m: Candle[];
  let candles1m: Candle[];

  try {
    [candles15m, candles5m, candles1m] = await Promise.all([
      fetchCandles(symbol, "15m", 50),
      fetchCandles(symbol, "5m", 50),
      fetchCandles(symbol, "1m", 30),
    ]);
    if (candles1m.length > 0) {
      price = candles1m[candles1m.length - 1].close;
    }
  } catch {
    // Mock fallback — consistent with existing mock patterns
    price = price > 0 ? price : 100 + Math.random() * 900;
    candles15m = generateMockCandles(50, price);
    candles5m = generateMockCandles(50, price);
    candles1m = generateMockCandles(30, price);
  }

  const flowState = computeFlowState(candles1m);
  const divergenceState = computeDivergenceState(candles5m, candles1m);

  return {
    symbol,
    computeTier: PriorityTier.HOT,
    price,
    flowState,
    divergenceState,
    candles15m,
    candles5m,
    candles1m,
    computedAt,
    computeMs: performance.now() - t0,
  };
}

// ─── BinanceAdapter object (convenience re-export) ────────────────────────────

export const binanceAdapter = {
  fetchCandles,
  fetchTickerPrice,
  fetchMultipleTickers,
  computeFlowState,
  computeDivergenceState,
  computeTrailingSL,
  lightCompute,
  standardCompute,
  deepCompute,
};
