/**
 * Lightweight local persistence layer.
 * Debounced writes to localStorage. Restores last stable state on reload.
 * Never writes on every tiny change — only on meaningful diffs, max once per key interval.
 */

import type { DiagnosticsData, RadarEvent, SymbolData } from "../types/d64";
import type { SymbolState } from "../types/d64";
import { PriorityTier, RuntimeHealth } from "../types/d64";
import type {
  LocalSnapshot,
  SymbolSnapshot,
  WatchlistEntry,
} from "../types/d64";

export interface StableStateSnapshot {
  state: SymbolState;
  entryCoeff: number;
  holdCoeff: number;
  exitCoeff: number;
  continuationCoeff: number;
  stateChangedAt: number;
}

export interface LocalCacheSnapshot {
  selectedSymbol: string | null;
  stableStates: Record<string, StableStateSnapshot>;
  radarEvents: RadarEvent[];
  diagnostics: Partial<DiagnosticsData>;
  fullSnapshot: LocalSnapshot | null;
}

// ─── Storage keys ────────────────────────────────────────────────────────────

const KEY_SELECTED = "d64_selected_symbol";
const KEY_STABLE_STATES = "d64_stable_states";
const KEY_RADAR_EVENTS = "d64_radar_events";
const KEY_DIAGNOSTICS = "d64_diagnostics";

export const D64_SNAPSHOT_KEY = "d64_snapshot_v2";
export const D64_WATCHLIST_KEY = "d64_watchlist";

// ─── Debounce helpers ────────────────────────────────────────────────────────

// Shared debounce timers for legacy keys
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
// Last written values per key (for diff check)
const lastWritten = new Map<string, string>();

const DEBOUNCE_MS = 2_000;
const MAX_WRITE_INTERVAL_MS = 3_000;

function safeWrite(key: string, value: unknown): void {
  const serialized = JSON.stringify(value);
  if (lastWritten.get(key) === serialized) return;

  const existing = debounceTimers.get(key);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    try {
      localStorage.setItem(key, serialized);
      lastWritten.set(key, serialized);
    } catch {
      // localStorage full or unavailable — silently skip
    }
    debounceTimers.delete(key);
  }, DEBOUNCE_MS);

  debounceTimers.set(key, timer);
}

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ─── Legacy exports (preserved) ─────────────────────────────────────────────

/** Save last selected symbol */
export function saveSelectedSymbol(symbol: string | null): void {
  safeWrite(KEY_SELECTED, symbol);
}

/** Load last selected symbol */
export function loadSelectedSymbol(): string | null {
  return safeRead<string | null>(KEY_SELECTED, null);
}

/** Save stable state snapshots for symbols */
export function saveStableStates(symbols: Record<string, SymbolData>): void {
  const snapshots: Record<string, StableStateSnapshot> = {};
  for (const [sym, data] of Object.entries(symbols)) {
    if (data.state === "IDLE" || !data.stateChangedAt) continue;
    snapshots[sym] = {
      state: data.state,
      entryCoeff: data.entryCoeff,
      holdCoeff: data.holdCoeff,
      exitCoeff: data.exitCoeff,
      continuationCoeff: data.continuationCoeff ?? 0,
      stateChangedAt: data.stateChangedAt,
    };
  }
  safeWrite(KEY_STABLE_STATES, snapshots);
}

/** Load stable state snapshots */
export function loadStableStates(): Record<string, StableStateSnapshot> {
  return safeRead<Record<string, StableStateSnapshot>>(KEY_STABLE_STATES, {});
}

/** Save recent radar events (last 20) */
export function saveRadarEvents(events: RadarEvent[]): void {
  safeWrite(KEY_RADAR_EVENTS, events.slice(0, 20));
}

/** Load radar events */
export function loadRadarEvents(): RadarEvent[] {
  return safeRead<RadarEvent[]>(KEY_RADAR_EVENTS, []);
}

/** Save diagnostics snapshot */
export function saveDiagnostics(diagnostics: Partial<DiagnosticsData>): void {
  safeWrite(KEY_DIAGNOSTICS, diagnostics);
}

/** Load diagnostics snapshot */
export function loadDiagnostics(): Partial<DiagnosticsData> {
  return safeRead<Partial<DiagnosticsData>>(KEY_DIAGNOSTICS, {});
}

// Throttle state persistence writes to max once per MAX_WRITE_INTERVAL_MS
let lastStableStateWriteAt = 0;

export function saveStableStatesThrottled(
  symbols: Record<string, SymbolData>,
): void {
  const now = Date.now();
  if (now - lastStableStateWriteAt < MAX_WRITE_INTERVAL_MS) return;
  lastStableStateWriteAt = now;
  saveStableStates(symbols);
}

// ─── Full snapshot persistence ───────────────────────────────────────────────

const SNAPSHOT_DEBOUNCE_MS = 5_000;
const SNAPSHOT_MAX_AGE_MS = 4 * 60 * 60 * 1_000; // 4 hours

let snapshotDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSnapshot: Partial<LocalSnapshot> = {};

function flushSnapshotNow(): void {
  try {
    // Read existing stored snapshot and deep-merge
    const raw = localStorage.getItem(D64_SNAPSHOT_KEY);
    let existing: Partial<LocalSnapshot> = {};
    if (raw) {
      try {
        existing = JSON.parse(raw) as Partial<LocalSnapshot>;
      } catch {
        /* ignore */
      }
    }

    // Merge: pending fields overwrite existing, but never overwrite watchlist from this path
    const merged: Partial<LocalSnapshot> = {
      ...existing,
      ...pendingSnapshot,
      // Restore watchlist from existing — watchlist has its own save path
      watchlist: existing.watchlist,
      // Merge symbolSnapshots shallowly (new entries overwrite old per-symbol)
      symbolSnapshots: {
        ...(existing.symbolSnapshots ?? {}),
        ...(pendingSnapshot.symbolSnapshots ?? {}),
      },
      savedAt: Date.now(),
    };

    localStorage.setItem(D64_SNAPSHOT_KEY, JSON.stringify(merged));
    pendingSnapshot = {};
  } catch {
    // Silently skip — localStorage full or unavailable
  }
}

/**
 * Save a full or partial LocalSnapshot.
 * Debounced 5s. Does NOT overwrite watchlist.
 */
export function saveFullSnapshot(snapshot: Partial<LocalSnapshot>): void {
  // Merge into pending (deep merge for symbolSnapshots)
  pendingSnapshot = {
    ...pendingSnapshot,
    ...snapshot,
    symbolSnapshots: {
      ...(pendingSnapshot.symbolSnapshots ?? {}),
      ...(snapshot.symbolSnapshots ?? {}),
    },
  };

  if (snapshotDebounceTimer) clearTimeout(snapshotDebounceTimer);
  snapshotDebounceTimer = setTimeout(() => {
    flushSnapshotNow();
    snapshotDebounceTimer = null;
  }, SNAPSHOT_DEBOUNCE_MS);
}

/**
 * Load full snapshot from storage.
 * Returns null if missing, corrupted, or older than 4 hours.
 */
export function loadFullSnapshot(): LocalSnapshot | null {
  try {
    const raw = localStorage.getItem(D64_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalSnapshot;
    if (!parsed || typeof parsed.savedAt !== "number") return null;
    if (Date.now() - parsed.savedAt > SNAPSHOT_MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Force immediate write of the pending full snapshot (call on pollingEngine.stop()) */
export function flushFullSnapshot(): void {
  if (snapshotDebounceTimer) {
    clearTimeout(snapshotDebounceTimer);
    snapshotDebounceTimer = null;
  }
  if (Object.keys(pendingSnapshot).length > 0) {
    flushSnapshotNow();
  }
}

// ─── Per-symbol snapshot persistence ────────────────────────────────────────

const SYMBOL_FLUSH_INTERVAL_MS = 5_000;

let pendingSymbolSnapshots: Record<string, SymbolSnapshot> = {};
let symbolFlushTimer: ReturnType<typeof setTimeout> | null = null;

function flushSymbolSnapshots(): void {
  if (Object.keys(pendingSymbolSnapshots).length === 0) return;
  // Merge into full snapshot
  saveFullSnapshot({ symbolSnapshots: { ...pendingSymbolSnapshots } });
  pendingSymbolSnapshots = {};
}

/**
 * Create a SymbolSnapshot from SymbolData and schedule a throttled flush.
 */
export function saveSymbolSnapshot(symbol: string, data: SymbolData): void {
  const snap: SymbolSnapshot = {
    symbol,
    lastState: data.state,
    lastCoefficients: {
      entry: data.entryCoeff,
      hold: data.holdCoeff,
      exit: data.exitCoeff,
      continuation: data.continuationCoeff,
    },
    lastPrice: data.price,
    lastPriority: data.priorityTier ?? PriorityTier.COLD,
    lastRuntimeHealth: data.runtimeHealth ?? RuntimeHealth.HEALTHY,
    snapshotAt: Date.now(),
    freshnessMs: data.staleAfterMs ?? 0,
  };

  pendingSymbolSnapshots[symbol] = snap;

  if (!symbolFlushTimer) {
    symbolFlushTimer = setTimeout(() => {
      flushSymbolSnapshots();
      symbolFlushTimer = null;
    }, SYMBOL_FLUSH_INTERVAL_MS);
  }
}

// ─── Top boards persistence ──────────────────────────────────────────────────

const BOARDS_DEBOUNCE_MS = 5_000;
let boardsDebounceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Save recent top boards to LocalSnapshot.
 * Debounced 5s.
 */
export function saveTopBoards(boards: {
  pressure: string[];
  actionable: string[];
  continuation: string[];
}): void {
  if (boardsDebounceTimer) clearTimeout(boardsDebounceTimer);
  boardsDebounceTimer = setTimeout(() => {
    saveFullSnapshot({ recentTopBoards: boards });
    boardsDebounceTimer = null;
  }, BOARDS_DEBOUNCE_MS);
}

// ─── Watchlist persistence ───────────────────────────────────────────────────

const WATCHLIST_DEBOUNCE_MS = 2_000;
const WATCHLIST_MAX_ENTRIES = 50;

let watchlistDebounceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Save watchlist to D64_WATCHLIST_KEY. Debounced 2s. Max 50 entries.
 */
export function saveWatchlist(entries: WatchlistEntry[]): void {
  const capped = entries.slice(0, WATCHLIST_MAX_ENTRIES);
  if (watchlistDebounceTimer) clearTimeout(watchlistDebounceTimer);
  watchlistDebounceTimer = setTimeout(() => {
    try {
      localStorage.setItem(D64_WATCHLIST_KEY, JSON.stringify(capped));
    } catch {
      // Silently skip
    }
    watchlistDebounceTimer = null;
  }, WATCHLIST_DEBOUNCE_MS);
}

/**
 * Load watchlist from D64_WATCHLIST_KEY. Returns [] on error.
 */
export function loadWatchlist(): WatchlistEntry[] {
  try {
    const raw = localStorage.getItem(D64_WATCHLIST_KEY);
    if (!raw) return [];
    return JSON.parse(raw) as WatchlistEntry[];
  } catch {
    return [];
  }
}

// ─── Runtime health persistence ──────────────────────────────────────────────

const HEALTH_MIN_WRITE_INTERVAL_MS = 10_000;
let lastHealthWriteAt = 0;

/**
 * Persist runtime health into LocalSnapshot.
 * Throttled — max write every 10s.
 */
export function saveRuntimeHealth(health: RuntimeHealth): void {
  const now = Date.now();
  if (now - lastHealthWriteAt < HEALTH_MIN_WRITE_INTERVAL_MS) return;
  lastHealthWriteAt = now;
  saveFullSnapshot({ runtimeHealthSnapshot: health });
}

// ─── loadAll / flushAll ──────────────────────────────────────────────────────

/** Load all persisted state in one call */
export function loadAll(): LocalCacheSnapshot {
  return {
    selectedSymbol: loadSelectedSymbol(),
    stableStates: loadStableStates(),
    radarEvents: loadRadarEvents(),
    diagnostics: loadDiagnostics(),
    fullSnapshot: loadFullSnapshot(),
  };
}

/** Flush all pending debounced writes immediately */
export function flushAll(): void {
  // Legacy timers
  for (const [, timer] of debounceTimers) {
    clearTimeout(timer);
  }
  debounceTimers.clear();

  // New timers
  if (snapshotDebounceTimer) {
    clearTimeout(snapshotDebounceTimer);
    snapshotDebounceTimer = null;
  }
  if (symbolFlushTimer) {
    clearTimeout(symbolFlushTimer);
    symbolFlushTimer = null;
  }
  if (boardsDebounceTimer) {
    clearTimeout(boardsDebounceTimer);
    boardsDebounceTimer = null;
  }
  if (watchlistDebounceTimer) {
    clearTimeout(watchlistDebounceTimer);
    watchlistDebounceTimer = null;
  }

  // Flush pending symbol snapshots into the full snapshot batch
  if (Object.keys(pendingSymbolSnapshots).length > 0) {
    pendingSnapshot = {
      ...pendingSnapshot,
      symbolSnapshots: {
        ...(pendingSnapshot.symbolSnapshots ?? {}),
        ...pendingSymbolSnapshots,
      },
    };
    pendingSymbolSnapshots = {};
  }

  // Now flush full snapshot immediately
  if (Object.keys(pendingSnapshot).length > 0) {
    flushSnapshotNow();
  }
}
