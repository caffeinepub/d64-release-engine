/**
 * SymbolUniverseRegistry — singleton that manages the universe of known symbols.
 * Initialized from static SYMBOL_UNIVERSE on first access.
 * Tracks tier assignment, compute freshness, error counts, and activation state.
 */

import { SYMBOL_UNIVERSE } from "../data/symbolUniverse";
import { PriorityTier } from "../types/d64";
import type { SymbolRegistryEntry, SymbolUniverseStats } from "../types/d64";

const STALE_THRESHOLD_MS = 30_000; // symbol is stale if lastComputeAt is 0 or > 30s ago

class SymbolUniverseRegistry {
  private registry: Map<string, SymbolRegistryEntry> = new Map();
  private lastDiscoveryAt = 0;
  private _initialized = false;

  constructor() {
    this.initialize(SYMBOL_UNIVERSE);
  }

  /** Populate registry from symbol array. Sets all as active, COLD tier, zeroed stats. */
  initialize(symbols: string[]): void {
    this.registry.clear();
    for (const symbol of symbols) {
      const baseAsset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
      this.registry.set(symbol, {
        symbol,
        baseAsset,
        quoteAsset: "USDT",
        isActive: true,
        currentTier: PriorityTier.COLD,
        lastComputeAt: 0,
        freshnessMs: 0,
        errorCount: 0,
      });
    }
    this.lastDiscoveryAt = Date.now();
    this._initialized = true;
  }

  /** All active symbol strings. */
  getAllSymbols(): string[] {
    const result: string[] = [];
    for (const entry of this.registry.values()) {
      if (entry.isActive) result.push(entry.symbol);
    }
    return result;
  }

  /** Filter active symbols by current tier. */
  getSymbolsByTier(tier: PriorityTier): string[] {
    const result: string[] = [];
    for (const entry of this.registry.values()) {
      if (entry.isActive && entry.currentTier === tier) {
        result.push(entry.symbol);
      }
    }
    return result;
  }

  /** Update currentTier for a symbol. No-op if symbol unknown. */
  updateTier(symbol: string, tier: PriorityTier): void {
    const entry = this.registry.get(symbol);
    if (!entry) return;
    entry.currentTier = tier;
  }

  /** Record a compute pass — set lastComputeAt = now, update freshnessMs. */
  updateLastCompute(symbol: string): void {
    const entry = this.registry.get(symbol);
    if (!entry) return;
    const now = Date.now();
    entry.freshnessMs = entry.lastComputeAt > 0 ? now - entry.lastComputeAt : 0;
    entry.lastComputeAt = now;
  }

  /** Increment errorCount for a symbol. */
  recordError(symbol: string): void {
    const entry = this.registry.get(symbol);
    if (!entry) return;
    entry.errorCount += 1;
  }

  /** Reset errorCount to 0 for a symbol. */
  resetErrors(symbol: string): void {
    const entry = this.registry.get(symbol);
    if (!entry) return;
    entry.errorCount = 0;
  }

  /** Deactivate a symbol — excluded from getAllSymbols and tier queries. */
  deactivate(symbol: string): void {
    const entry = this.registry.get(symbol);
    if (!entry) return;
    entry.isActive = false;
  }

  /** Reactivate a previously deactivated symbol. */
  activate(symbol: string): void {
    const entry = this.registry.get(symbol);
    if (!entry) return;
    entry.isActive = true;
  }

  /** Get raw registry entry (including inactive). */
  getEntry(symbol: string): SymbolRegistryEntry | undefined {
    return this.registry.get(symbol);
  }

  /** Aggregate stats across the whole universe. */
  getStats(): SymbolUniverseStats {
    const tierCounts: Record<PriorityTier, number> = {
      [PriorityTier.COLD]: 0,
      [PriorityTier.WARM]: 0,
      [PriorityTier.HOT]: 0,
      [PriorityTier.CRITICAL]: 0,
    };

    let staleCount = 0;
    let errorCount = 0;
    const now = Date.now();

    for (const entry of this.registry.values()) {
      if (!entry.isActive) continue;
      tierCounts[entry.currentTier] += 1;
      const isStale =
        entry.lastComputeAt === 0 ||
        now - entry.lastComputeAt > STALE_THRESHOLD_MS;
      if (isStale) staleCount += 1;
      if (entry.errorCount > 0) errorCount += 1;
    }

    return {
      totalSymbols: this.getAllSymbols().length,
      tierCounts,
      staleCount,
      errorCount,
      lastDiscoveryAt: this.lastDiscoveryAt,
    };
  }

  get initialized(): boolean {
    return this._initialized;
  }
}

export const symbolUniverseRegistry = new SymbolUniverseRegistry();
