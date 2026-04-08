/**
 * WatchlistManager — singleton for operator-defined symbol pinning.
 * Symbols on the watchlist receive a minimum tier floor, preventing demotion
 * below their forceTier. Persists via localCache.
 */

import { PriorityTier } from "../types/d64";
import type { WatchlistEntry } from "../types/d64";

// ─── Local persistence helpers (inline to avoid requiring localCache changes) ──

const KEY_WATCHLIST = "d64_watchlist";

function saveWatchlist(entries: WatchlistEntry[]): void {
  try {
    localStorage.setItem(KEY_WATCHLIST, JSON.stringify(entries));
  } catch {
    // localStorage full or unavailable — silently skip
  }
}

function loadWatchlist(): WatchlistEntry[] {
  try {
    const raw = localStorage.getItem(KEY_WATCHLIST);
    if (!raw) return [];
    return JSON.parse(raw) as WatchlistEntry[];
  } catch {
    return [];
  }
}

// ─── WatchlistManager ─────────────────────────────────────────────────────────

class WatchlistManager {
  private watchlist: WatchlistEntry[] = [];
  private loaded = false;

  constructor() {
    this.loadFromStorage();
  }

  /**
   * Add a symbol to the watchlist.
   * If already present, the existing entry is kept unchanged.
   * forceTier defaults to HOT if not specified.
   */
  addSymbol(
    symbol: string,
    forceTier: PriorityTier = PriorityTier.HOT,
    notes?: string,
  ): void {
    this.ensureLoaded();
    if (this.isOnWatchlist(symbol)) return;
    this.watchlist.push({
      symbol,
      addedAt: Date.now(),
      forceTier,
      notes,
    });
    this.saveToStorage();
  }

  /** Remove a symbol from the watchlist. No-op if not present. */
  removeSymbol(symbol: string): void {
    this.ensureLoaded();
    const before = this.watchlist.length;
    this.watchlist = this.watchlist.filter((e) => e.symbol !== symbol);
    if (this.watchlist.length !== before) {
      this.saveToStorage();
    }
  }

  /** Return the full watchlist snapshot. */
  getWatchlist(): WatchlistEntry[] {
    this.ensureLoaded();
    return [...this.watchlist];
  }

  /** Check if a symbol is currently on the watchlist. */
  isOnWatchlist(symbol: string): boolean {
    this.ensureLoaded();
    return this.watchlist.some((e) => e.symbol === symbol);
  }

  /**
   * Returns the effective tier for a symbol.
   * If the symbol is on the watchlist and its forceTier > classifiedTier,
   * the forceTier is returned — preventing demotion below the floor.
   * Otherwise returns classifiedTier unchanged.
   */
  getEffectiveTier(symbol: string, classifiedTier: PriorityTier): PriorityTier {
    this.ensureLoaded();
    const entry = this.watchlist.find((e) => e.symbol === symbol);
    if (entry && entry.forceTier > classifiedTier) {
      return entry.forceTier;
    }
    return classifiedTier;
  }

  /** Load watchlist from localStorage. Called automatically on first access. */
  loadFromStorage(): void {
    this.watchlist = loadWatchlist();
    this.loaded = true;
  }

  /** Persist current watchlist to localStorage immediately. */
  saveToStorage(): void {
    saveWatchlist(this.watchlist);
  }

  private ensureLoaded(): void {
    if (!this.loaded) this.loadFromStorage();
  }
}

export const watchlistManager = new WatchlistManager();
