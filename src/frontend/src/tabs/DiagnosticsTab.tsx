import { useEffect, useMemo, useState } from "react";
import { metricsCollector } from "../engine/metricsCollector";
import { runtimeHealthManager } from "../engine/runtimeHealthManager";
import { selectDataCompletionStats } from "../engine/selectors";
import { useD64Store } from "../store/d64Store";
import type {
  RuntimeMetrics,
  TierMetrics,
  TierPhysicsSnapshot,
} from "../types/d64";
import type { SymbolData } from "../types/d64";
import {
  DataState,
  PriorityTier,
  RuntimeHealth,
  SymbolState,
} from "../types/d64";

// ─── Types ────────────────────────────────────────────────────────────────────

export type HealthLevel =
  | "HEALTHY"
  | "MINOR STALENESS"
  | "DEGRADED"
  | "UNSAFE FOR ENTRY";

// ─── State distribution config ────────────────────────────────────────────────

const ALL_STATES: SymbolState[] = [
  SymbolState.IDLE,
  SymbolState.BUILDING,
  SymbolState.COMPRESSING,
  SymbolState.ACCUMULATING,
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
  SymbolState.INVALIDATED,
];

const ACTIVE_STATES = new Set([
  SymbolState.ENTRY_NOW,
  SymbolState.IGNITION,
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
]);

const POST_ENTRY_STATES = new Set([
  SymbolState.IGNITION,
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
  SymbolState.BLOW_OFF_RISK,
  SymbolState.EXHAUST_RISK,
  SymbolState.EXIT_PRESSURE,
  SymbolState.EXIT_NOW,
]);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatTimestamp(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function formatErrorTimestamp(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `[${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}]`;
}

function latencyColor(ms: number): string {
  if (ms < 100) return "text-emerald-400";
  if (ms < 500) return "text-amber-400";
  return "text-red-400";
}

function stalenessColor(ageMs: number): string {
  if (ageMs > 5000) return "text-red-400";
  if (ageMs > 2000) return "text-amber-400";
  return "text-emerald-400";
}

function stalenessBg(ageMs: number): string {
  if (ageMs > 5000) return "bg-red-500/10 border-red-500/30";
  if (ageMs > 2000) return "bg-amber-500/10 border-amber-500/30";
  return "bg-emerald-500/5 border-emerald-500/20";
}

export function determineHealth(
  isMockMode: boolean,
  staleCount: number,
  errorCount: number,
  lowRelCount: number,
): HealthLevel {
  if (isMockMode) return "HEALTHY";
  if (errorCount > 5 || staleCount > 10 || lowRelCount > 15)
    return "UNSAFE FOR ENTRY";
  if (errorCount > 2 || staleCount > 5 || lowRelCount > 8) return "DEGRADED";
  if (staleCount > 0 || errorCount > 0 || lowRelCount > 0)
    return "MINOR STALENESS";
  return "HEALTHY";
}

export function healthBadgeClass(level: HealthLevel): string {
  switch (level) {
    case "HEALTHY":
      return "bg-emerald-500/15 text-emerald-400 border-emerald-500/40";
    case "MINOR STALENESS":
      return "bg-amber-500/15 text-amber-400 border-amber-500/40";
    case "DEGRADED":
      return "bg-orange-500/15 text-orange-400 border-orange-500/40";
    case "UNSAFE FOR ENTRY":
      return "bg-red-500/15 text-red-400 border-red-500/40";
  }
}

function runtimeHealthBadgeClass(h: RuntimeHealth): string {
  switch (h) {
    case RuntimeHealth.HEALTHY:
      return "bg-emerald-500/15 text-emerald-400 border-emerald-500/40";
    case RuntimeHealth.MINOR_STALENESS:
      return "bg-amber-500/15 text-amber-400 border-amber-500/40";
    case RuntimeHealth.DEGRADED:
      return "bg-orange-500/15 text-orange-400 border-orange-500/40";
    case RuntimeHealth.UNSAFE:
      return "bg-red-500/15 text-red-400 border-red-500/40";
  }
}

function tierLabel(tier: PriorityTier): string {
  switch (tier) {
    case PriorityTier.COLD:
      return "COLD";
    case PriorityTier.WARM:
      return "WARM";
    case PriorityTier.HOT:
      return "HOT";
    case PriorityTier.CRITICAL:
      return "CRITICAL";
  }
}

function tierBadgeClass(tier: PriorityTier): string {
  switch (tier) {
    case PriorityTier.COLD:
      return "text-muted-foreground/60";
    case PriorityTier.WARM:
      return "text-blue-400";
    case PriorityTier.HOT:
      return "text-amber-400";
    case PriorityTier.CRITICAL:
      return "text-red-400";
  }
}

/** Derive a tier status label from TierPhysicsSnapshot (actual vs target cadence) */
function tierPhysicsStatus(snap: TierPhysicsSnapshot): {
  label: string;
  cls: string;
} {
  if (snap.actualCadenceMs === 0) {
    return { label: "INIT", cls: "text-muted-foreground/50" };
  }
  const ratio = snap.actualCadenceMs / snap.targetCadenceMs;
  if (snap.skippedCycles > 2) return { label: "UNSAFE", cls: "text-red-400" };
  if (ratio > 3) return { label: "UNSAFE", cls: "text-red-400" };
  if (ratio > 2) return { label: "DEGRADED", cls: "text-orange-400" };
  if (ratio > 1.2) return { label: "STALE", cls: "text-amber-400" };
  return { label: "HEALTHY", cls: "text-emerald-400" };
}

function formatMs(ms: number): string {
  if (ms === 0) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function formatAge(ms: number): string {
  if (!ms) return "never";
  const ageMs = Date.now() - ms;
  if (ageMs < 1000) return `${ageMs}ms ago`;
  if (ageMs < 60_000) return `${(ageMs / 1000).toFixed(1)}s ago`;
  return `${Math.floor(ageMs / 60_000)}m ago`;
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function SectionTitle({ title, count }: { title: string; count?: number }) {
  return (
    <div className="flex items-center gap-2 pt-5 pb-2 border-b border-border/40">
      <span className="text-[9px] font-mono font-bold tracking-[0.2em] text-muted-foreground uppercase">
        {title}
      </span>
      {count !== undefined && (
        <span className="text-[9px] font-mono text-muted-foreground/60">
          [{count}]
        </span>
      )}
    </div>
  );
}

function MetricRow({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string | number;
  valueClass?: string;
}) {
  return (
    <div className="flex justify-between items-center py-1.5 border-b border-border/30">
      <span className="text-[10px] font-mono text-muted-foreground tracking-wide min-w-0">
        {label}
      </span>
      <span
        className={`text-[10px] font-mono font-semibold tabular-nums ml-4 ${valueClass ?? "text-foreground"}`}
      >
        {value}
      </span>
    </div>
  );
}

function EmptyState({ msg }: { msg: string }) {
  return (
    <div className="py-2 text-[10px] font-mono text-muted-foreground/50 italic">
      {msg}
    </div>
  );
}

// ─── Runtime Physics Table ────────────────────────────────────────────────────

function RuntimePhysicsTable({ physics }: { physics: TierPhysicsSnapshot[] }) {
  // Order: CRITICAL first (most important)
  const ordered = [
    PriorityTier.CRITICAL,
    PriorityTier.HOT,
    PriorityTier.WARM,
    PriorityTier.COLD,
  ];

  if (physics.length === 0) {
    return <EmptyState msg="No completed cycles yet — engine initializing." />;
  }

  const snapByTier: Record<number, TierPhysicsSnapshot> = {};
  for (const snap of physics) {
    snapByTier[Number(snap.tier)] = snap;
  }

  return (
    <div className="overflow-x-auto -mx-1" data-ocid="diag-physics-table">
      <table className="w-full min-w-[460px] text-[9px] font-mono border-collapse">
        <thead>
          <tr>
            {[
              "TIER",
              "TARGET",
              "ACTUAL",
              "AVG COMPUTE",
              "SKIPPED",
              "BACKLOG",
              "STATUS",
            ].map((h) => (
              <th
                key={h}
                className="text-left text-[8px] font-mono text-muted-foreground/50 uppercase tracking-wide pb-1 pr-2 border-b border-border/30 font-normal"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ordered.map((tier) => {
            const snap = snapByTier[tier];
            if (!snap) {
              return (
                <tr key={tier} className="border-b border-border/20">
                  <td
                    className={`py-1.5 pr-2 font-bold ${tierBadgeClass(tier)}`}
                  >
                    {tierLabel(tier)}
                  </td>
                  <td colSpan={6} className="text-muted-foreground/30 pr-2">
                    —
                  </td>
                </tr>
              );
            }
            const status = tierPhysicsStatus(snap);
            const cadenceDrift =
              snap.actualCadenceMs > 0
                ? snap.actualCadenceMs / snap.targetCadenceMs
                : 0;
            const actualCls =
              cadenceDrift > 2
                ? "text-red-400"
                : cadenceDrift > 1.2
                  ? "text-amber-400"
                  : snap.actualCadenceMs === 0
                    ? "text-muted-foreground/40"
                    : "text-emerald-400";
            const computeCls =
              snap.avgComputeTimeMs > 100
                ? "text-red-400"
                : snap.avgComputeTimeMs > 40
                  ? "text-amber-400"
                  : snap.avgComputeTimeMs === 0
                    ? "text-muted-foreground/40"
                    : "text-emerald-400";
            const skippedCls =
              snap.skippedCycles > 2
                ? "text-red-400"
                : snap.skippedCycles > 0
                  ? "text-amber-400"
                  : "text-muted-foreground/40";
            const backlogCls =
              snap.backlogDepth > 5
                ? "text-amber-400"
                : "text-muted-foreground/40";

            return (
              <tr
                key={tier}
                className="border-b border-border/20 hover:bg-muted/5"
                data-ocid={`diag-physics-row-${tier}`}
              >
                <td className={`py-1.5 pr-2 font-bold ${tierBadgeClass(tier)}`}>
                  {tierLabel(tier)}
                </td>
                <td className="py-1.5 pr-2 text-muted-foreground tabular-nums">
                  {formatMs(snap.targetCadenceMs)}
                </td>
                <td className={`py-1.5 pr-2 tabular-nums ${actualCls}`}>
                  {formatMs(snap.actualCadenceMs)}
                </td>
                <td className={`py-1.5 pr-2 tabular-nums ${computeCls}`}>
                  {snap.avgComputeTimeMs > 0
                    ? `${snap.avgComputeTimeMs.toFixed(1)}ms`
                    : "—"}
                </td>
                <td
                  className={`py-1.5 pr-2 tabular-nums font-bold ${skippedCls}`}
                >
                  {snap.skippedCycles}
                </td>
                <td className={`py-1.5 pr-2 tabular-nums ${backlogCls}`}>
                  {snap.backlogDepth}
                </td>
                <td className={`py-1.5 font-bold ${status.cls}`}>
                  {status.label}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-1 text-[8px] font-mono text-muted-foreground/30 leading-tight">
        Target = nominal timer cadence · Actual = completed-cycle measured
        cadence · Skipped = guard-locked cycles
      </div>
    </div>
  );
}

// ─── Runtime Health Summary Card ──────────────────────────────────────────────

function RuntimeHealthSummaryCard({
  entryBlockReason,
}: {
  entryBlockReason: string;
}) {
  const overallHealth = runtimeHealthManager.getOverallHealth();
  const isEntryPermitted = runtimeHealthManager.isEntryPermitted();

  return (
    <div
      className={`rounded border px-3 py-2 flex items-start gap-3 ${
        !isEntryPermitted
          ? "border-red-500/40 bg-red-950/20"
          : overallHealth === RuntimeHealth.DEGRADED
            ? "border-orange-500/30 bg-orange-950/10"
            : overallHealth === RuntimeHealth.MINOR_STALENESS
              ? "border-amber-500/30 bg-amber-950/10"
              : "border-emerald-500/20 bg-emerald-950/5"
      }`}
      data-ocid="diag-health-summary-card"
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span
            className={`px-2 py-0.5 rounded border text-[9px] font-mono font-bold tracking-wider uppercase ${runtimeHealthBadgeClass(overallHealth)}`}
            data-ocid="engine-health-badge"
          >
            {overallHealth}
          </span>
          <span
            className={`text-[10px] font-mono font-semibold ${isEntryPermitted ? "text-emerald-400" : "text-red-400"}`}
            data-ocid="engine-entry-permitted"
          >
            {isEntryPermitted ? "Entry Open" : "Entry Blocked"}
          </span>
        </div>
        {!isEntryPermitted && (
          <div className="text-[9px] font-mono text-red-400/80 mt-0.5">
            {entryBlockReason || "Runtime UNSAFE — new entries blocked."}
          </div>
        )}
        {isEntryPermitted && overallHealth !== RuntimeHealth.HEALTHY && (
          <div className="text-[9px] font-mono text-amber-400/70 mt-0.5">
            Reliability scores are capped due to runtime degradation.
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Entry Blocked Banner ──────────────────────────────────────────────────────

function EntryBlockedBanner({
  entryBlocked,
  entryBlockReason,
}: {
  entryBlocked: boolean;
  entryBlockReason: string;
}) {
  if (!entryBlocked) return null;
  return (
    <div
      className="rounded border border-red-500/50 bg-red-950/30 px-3 py-2 flex items-start gap-2"
      data-ocid="diag-entry-blocked-banner"
    >
      <span className="text-red-400 text-sm shrink-0 mt-0.5">⛔</span>
      <div>
        <div className="text-[10px] font-mono font-bold text-red-400 tracking-wide">
          ENTRY BLOCKED — RUNTIME UNSAFE
        </div>
        <div className="text-[9px] font-mono text-red-400/80 mt-0.5">
          {entryBlockReason ||
            "Runtime health is UNSAFE. No new entries should be opened."}
        </div>
      </div>
    </div>
  );
}

// ─── Per-tier staleness counts ────────────────────────────────────────────────

function StaleCountsSection({ symbols }: { symbols: SymbolData[] }) {
  const tiers = [
    PriorityTier.CRITICAL,
    PriorityTier.HOT,
    PriorityTier.WARM,
    PriorityTier.COLD,
  ];

  const staleByTier: Record<number, number> = {};
  for (const tier of tiers) staleByTier[tier] = 0;

  for (const s of symbols) {
    if (s.isStale) {
      const tier = s.priorityTier ?? PriorityTier.COLD;
      staleByTier[tier] = (staleByTier[tier] ?? 0) + 1;
    }
  }

  const totalStale = symbols.filter((s) => s.isStale).length;

  return (
    <div className="py-1" data-ocid="diag-stale-counts">
      <div className="flex items-center justify-between mb-1">
        <span className="text-[9px] font-mono text-muted-foreground/60">
          Total stale symbols
        </span>
        <span
          className={`text-[9px] font-mono font-bold tabular-nums ${totalStale > 0 ? "text-amber-400" : "text-emerald-400"}`}
        >
          {totalStale}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {tiers.map((tier) => {
          const count = staleByTier[tier] ?? 0;
          return (
            <div
              key={tier}
              className="flex flex-col items-center py-1.5 rounded border border-border/30 bg-muted/5"
              data-ocid={`diag-stale-tier-${tier}`}
            >
              <span
                className={`text-[8px] font-mono font-bold ${tierBadgeClass(tier)}`}
              >
                {tierLabel(tier)}
              </span>
              <span
                className={`text-base font-mono font-bold tabular-nums mt-0.5 ${count > 0 ? "text-amber-400" : "text-muted-foreground/40"}`}
              >
                {count}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Deep compute symbols (HOT + CRITICAL) ────────────────────────────────────

function DeepComputeSymbols({ symbols }: { symbols: SymbolData[] }) {
  const deepSymbols = symbols
    .filter(
      (s) =>
        s.priorityTier === PriorityTier.HOT ||
        s.priorityTier === PriorityTier.CRITICAL,
    )
    .sort((a, b) => (b.priorityTier ?? 0) - (a.priorityTier ?? 0));

  if (deepSymbols.length === 0) {
    return <EmptyState msg="No symbols in HOT/CRITICAL tier." />;
  }

  return (
    <div className="space-y-0.5 py-1" data-ocid="diag-deep-compute-symbols">
      {deepSymbols.slice(0, 10).map((s) => {
        const tier = s.priorityTier ?? PriorityTier.HOT;
        const ageMs = s.lastUpdated > 0 ? Date.now() - s.lastUpdated : 0;
        return (
          <div
            key={s.symbol}
            className="flex items-center gap-2 px-2 py-1 rounded border border-border/20 bg-muted/5"
          >
            <span
              className={`text-[9px] font-mono font-bold w-12 ${tierBadgeClass(tier)}`}
            >
              {tierLabel(tier)}
            </span>
            <span className="text-[9px] font-mono text-foreground flex-1 truncate">
              {s.symbol.replace("USDT", "")}
            </span>
            <span className="text-[9px] font-mono text-muted-foreground/60">
              {s.state}
            </span>
            {s.computeMs !== undefined && (
              <span
                className={`text-[9px] font-mono tabular-nums ${s.computeMs > 40 ? "text-amber-400" : "text-emerald-400/70"}`}
              >
                {s.computeMs.toFixed(1)}ms
              </span>
            )}
            <span
              className={`text-[9px] font-mono tabular-nums ${ageMs > 5000 ? "text-amber-400" : "text-muted-foreground/40"}`}
            >
              {formatAge(s.lastUpdated)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ─── Event emission stats ─────────────────────────────────────────────────────

function EventEmissionStats({ metrics }: { metrics: RuntimeMetrics }) {
  const suppRatio =
    metrics.totalEventsEmitted + metrics.eventSpamSuppressed > 0
      ? (
          (metrics.eventSpamSuppressed /
            (metrics.totalEventsEmitted + metrics.eventSpamSuppressed)) *
          100
        ).toFixed(1)
      : "0.0";

  return (
    <div className="space-y-0" data-ocid="diag-event-stats">
      <MetricRow
        label="Total Events Emitted"
        value={metrics.totalEventsEmitted}
        valueClass="text-foreground"
      />
      <MetricRow
        label="Events Suppressed (dedup)"
        value={metrics.eventSpamSuppressed}
        valueClass={
          metrics.eventSpamSuppressed > 0
            ? "text-amber-400"
            : "text-muted-foreground/50"
        }
      />
      <MetricRow
        label="Suppression Rate"
        value={`${suppRatio}%`}
        valueClass={
          Number(suppRatio) > 30 ? "text-amber-400" : "text-emerald-400/70"
        }
      />
    </div>
  );
}

// ─── Staleness age bar for HOT symbols ───────────────────────────────────────

function HotSymbolStalenessBar({ sym }: { sym: SymbolData }) {
  const now = Date.now();
  const ageMs = sym.lastUpdated > 0 ? now - sym.lastUpdated : 0;
  const ageSec = (ageMs / 1000).toFixed(1);

  const colorClass =
    ageMs === 0
      ? "text-muted-foreground/40"
      : ageMs < 5000
        ? "text-emerald-400"
        : ageMs < 10000
          ? "text-amber-400"
          : "text-red-400";

  const barFill =
    sym.lastUpdated > 0 ? Math.min((ageMs / 15000) * 100, 100) : 0;
  const barClass =
    ageMs < 5000
      ? "bg-emerald-500"
      : ageMs < 10000
        ? "bg-amber-400"
        : "bg-red-500";

  return (
    <div className="flex items-center gap-2 py-1">
      <span className="text-[9px] font-mono text-muted-foreground w-20 truncate">
        {sym.symbol.replace("USDT", "")}
      </span>
      <div className="flex-1 h-1 bg-border/30 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${barClass}`}
          style={{ width: `${barFill}%` }}
        />
      </div>
      <span
        className={`text-[9px] font-mono tabular-nums w-12 text-right ${colorClass}`}
      >
        {sym.lastUpdated > 0 ? `${ageSec}s ago` : "—"}
      </span>
    </div>
  );
}

// ─── State distribution table ─────────────────────────────────────────────────

function StateDistributionTable({ symbols }: { symbols: SymbolData[] }) {
  const total = symbols.length || 1;
  return (
    <div className="space-y-0.5 py-1">
      {ALL_STATES.map((state) => {
        const count = symbols.filter((s) => s.state === state).length;
        const pct = ((count / total) * 100).toFixed(1);
        const isActive = ACTIVE_STATES.has(state);
        const barWidth = Math.max((count / total) * 100, count > 0 ? 2 : 0);
        return (
          <div
            key={state}
            className={`flex items-center gap-2 py-0.5 px-1 rounded ${isActive && count > 0 ? "bg-primary/5" : ""}`}
          >
            <span
              className={`w-28 text-[9px] font-mono tracking-wide truncate ${
                isActive && count > 0
                  ? "text-primary font-bold"
                  : "text-muted-foreground"
              }`}
            >
              {state}
            </span>
            <div className="flex-1 h-1 bg-border/30 rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full ${isActive ? "bg-primary" : "bg-muted-foreground/40"}`}
                style={{ width: `${barWidth}%` }}
              />
            </div>
            <span
              className={`w-6 text-right text-[9px] font-mono tabular-nums ${isActive && count > 0 ? "text-primary font-bold" : "text-muted-foreground/70"}`}
            >
              {count}
            </span>
            <span className="w-8 text-right text-[9px] font-mono tabular-nums text-muted-foreground/40">
              {pct}%
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ─── Top coefficients mini lists ──────────────────────────────────────────────

function TopCoeffList({
  items,
  label,
}: { items: { symbol: string; score: number }[]; label: string }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2">
      <div className="text-[9px] font-mono text-muted-foreground/60 mb-1">
        {label}
      </div>
      <div className="space-y-0.5">
        {items.map(({ symbol, score }, i) => (
          <div key={symbol} className="flex justify-between items-center">
            <span className="text-[9px] font-mono text-muted-foreground">
              {i + 1}. {symbol.replace("USDT", "")}
            </span>
            <span
              className={`text-[9px] font-mono font-bold tabular-nums ${score >= 70 ? "text-primary" : score >= 50 ? "text-amber-400" : "text-muted-foreground"}`}
            >
              {score.toFixed(1)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Data staleness table ─────────────────────────────────────────────────────

function StaleSymbolsSection({
  staleSymbols,
  isMockMode,
}: {
  staleSymbols: { symbol: string; field: string; ageMs: number }[];
  isMockMode: boolean;
}) {
  if (staleSymbols.length === 0) {
    return (
      <EmptyState
        msg={
          isMockMode
            ? "All data current (mock simulation)"
            : "All data current."
        }
      />
    );
  }

  const grouped = staleSymbols.reduce<
    Record<
      string,
      { tf15m: number | null; tf5m: number | null; tf1m: number | null }
    >
  >((acc, s) => {
    if (!acc[s.symbol]) acc[s.symbol] = { tf15m: null, tf5m: null, tf1m: null };
    if (s.field === "15m") acc[s.symbol].tf15m = s.ageMs;
    else if (s.field === "5m") acc[s.symbol].tf5m = s.ageMs;
    else if (s.field === "1m") acc[s.symbol].tf1m = s.ageMs;
    return acc;
  }, {});

  return (
    <div className="py-1">
      <div className="grid grid-cols-[1fr_40px_40px_40px_56px] gap-1 mb-1 px-1">
        {["SYMBOL", "15m", "5m", "1m", "STATUS"].map((h) => (
          <span
            key={h}
            className="text-[8px] font-mono text-muted-foreground/50 uppercase tracking-wide"
          >
            {h}
          </span>
        ))}
      </div>
      <div className="space-y-0.5">
        {Object.entries(grouped).map(([sym, ages]) => {
          const maxAge = Math.max(
            ages.tf15m ?? 0,
            ages.tf5m ?? 0,
            ages.tf1m ?? 0,
          );
          const status =
            maxAge > 5000 ? "STALE" : maxAge > 2000 ? "SLOW" : "OK";
          return (
            <div
              key={sym}
              className={`grid grid-cols-[1fr_40px_40px_40px_56px] gap-1 px-1 py-0.5 rounded border ${stalenessBg(maxAge)}`}
            >
              <span className="text-[9px] font-mono text-foreground truncate">
                {sym.replace("USDT", "")}
              </span>
              {(["15m", "5m", "1m"] as const).map((tf) => {
                const age =
                  tf === "15m"
                    ? ages.tf15m
                    : tf === "5m"
                      ? ages.tf5m
                      : ages.tf1m;
                return (
                  <span
                    key={tf}
                    className={`text-[9px] font-mono tabular-nums ${age !== null ? stalenessColor(age) : "text-muted-foreground/30"}`}
                  >
                    {age !== null ? `${(age / 1000).toFixed(1)}s` : "—"}
                  </span>
                );
              })}
              <span
                className={`text-[8px] font-mono font-bold ${stalenessColor(maxAge)}`}
              >
                {status}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Per-tier health table ────────────────────────────────────────────────────

function EngineHealthPerTierTable() {
  const now = Date.now();
  return (
    <div className="py-1">
      <div className="grid grid-cols-[56px_1fr_60px_56px] gap-1 mb-1 px-1">
        {["TIER", "HEALTH", "LAST RUN", "MISSED"].map((h) => (
          <span
            key={h}
            className="text-[8px] font-mono text-muted-foreground/50 uppercase tracking-wide"
          >
            {h}
          </span>
        ))}
      </div>
      <div className="space-y-0.5">
        {runtimeHealthManager
          .getHealthReportLegacy()
          .map(({ tier, health, lastRunAt, missedCount }) => {
            const ageMs = lastRunAt > 0 ? now - lastRunAt : -1;
            const ageSec =
              ageMs >= 0 ? `${(ageMs / 1000).toFixed(1)}s` : "never";
            return (
              <div
                key={tier}
                className="grid grid-cols-[56px_1fr_60px_56px] gap-1 px-1 py-0.5 rounded border border-border/30 bg-muted/10"
                data-ocid={`tier-health-${tier}`}
              >
                <span
                  className={`text-[9px] font-mono font-bold ${tierBadgeClass(tier)}`}
                >
                  {tierLabel(tier)}
                </span>
                <span
                  className={`text-[9px] font-mono font-semibold ${runtimeHealthBadgeClass(health).split(" ")[1]}`}
                >
                  {health}
                </span>
                <span className="text-[9px] font-mono tabular-nums text-muted-foreground">
                  {ageSec}
                </span>
                <span
                  className={`text-[9px] font-mono tabular-nums font-bold ${missedCount > 0 ? "text-amber-400" : "text-muted-foreground/40"}`}
                >
                  {missedCount}
                </span>
              </div>
            );
          })}
      </div>
    </div>
  );
}

// ─── Engine Metrics section ───────────────────────────────────────────────────

function EngineMetricsSection({ metrics }: { metrics: RuntimeMetrics }) {
  const tiers = [
    PriorityTier.COLD,
    PriorityTier.WARM,
    PriorityTier.HOT,
    PriorityTier.CRITICAL,
  ] as const;

  return (
    <>
      <div className="py-1">
        <div className="grid grid-cols-[52px_40px_48px_40px_36px_36px] gap-1 mb-1 px-1">
          {["TIER", "TOT", "AVG ms", "EVTS", "HIT", "MISS"].map((h) => (
            <span
              key={h}
              className="text-[8px] font-mono text-muted-foreground/50 uppercase tracking-wide"
            >
              {h}
            </span>
          ))}
        </div>
        <div className="space-y-0.5">
          {tiers.map((tier) => {
            const tm: TierMetrics = metrics.tierMetrics[tier];
            return (
              <div
                key={tier}
                className="grid grid-cols-[52px_40px_48px_40px_36px_36px] gap-1 px-1 py-0.5 rounded border border-border/30 bg-muted/10"
                data-ocid={`tier-metrics-${tier}`}
              >
                <span
                  className={`text-[9px] font-mono font-bold ${tierBadgeClass(tier)}`}
                >
                  {tierLabel(tier)}
                </span>
                <span className="text-[9px] font-mono tabular-nums text-foreground">
                  {tm.totalComputes}
                </span>
                <span
                  className={`text-[9px] font-mono tabular-nums ${tm.avgComputeMs > 50 ? "text-amber-400" : "text-emerald-400"}`}
                >
                  {tm.avgComputeMs.toFixed(1)}
                </span>
                <span className="text-[9px] font-mono tabular-nums text-muted-foreground">
                  {tm.eventsEmitted}
                </span>
                <span className="text-[9px] font-mono tabular-nums text-emerald-400/70">
                  {tm.cacheHits}
                </span>
                <span className="text-[9px] font-mono tabular-nums text-muted-foreground/50">
                  {tm.cacheMisses}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <MetricRow
        label="Avg UI Flush Time"
        value={`${metrics.avgUiFlushMs.toFixed(1)}ms`}
        valueClass={
          metrics.avgUiFlushMs > 16 ? "text-amber-400" : "text-emerald-400"
        }
      />
      <MetricRow
        label="Local Persist Writes"
        value={metrics.localPersistWrites}
        valueClass="text-muted-foreground/70"
      />
    </>
  );
}

// ─── NEW PANEL 1: Tier Cadence Truth (compact card rows) ─────────────────────

function TierCadenceTruthPanel({
  physics,
}: { physics: TierPhysicsSnapshot[] }) {
  const ordered = [
    PriorityTier.CRITICAL,
    PriorityTier.HOT,
    PriorityTier.WARM,
    PriorityTier.COLD,
  ];
  const snapByTier: Record<number, TierPhysicsSnapshot> = {};
  for (const snap of physics) snapByTier[Number(snap.tier)] = snap;

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-tier-cadence"
    >
      <div className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase mb-2">
        Tier Cadence Truth
      </div>
      <div className="space-y-1">
        {ordered.map((tier) => {
          const snap = snapByTier[tier];
          const tierCls = tierBadgeClass(tier);
          if (!snap) {
            return (
              <div key={tier} className="flex items-center gap-2 py-0.5">
                <span
                  className={`text-[9px] font-mono font-bold w-16 ${tierCls}`}
                >
                  {tierLabel(tier)}
                </span>
                <span className="text-[9px] font-mono text-muted-foreground/30">
                  — no cycles yet
                </span>
              </div>
            );
          }
          const drift =
            snap.actualCadenceMs > 0
              ? snap.actualCadenceMs / snap.targetCadenceMs
              : 0;
          const actualCls =
            drift > 2
              ? "text-red-400"
              : drift > 1.2
                ? "text-amber-400"
                : snap.actualCadenceMs === 0
                  ? "text-muted-foreground/40"
                  : "text-emerald-400";
          const skippedCls =
            snap.skippedCycles >= 3
              ? "bg-red-500/20 text-red-400 border-red-500/40"
              : snap.skippedCycles > 0
                ? "bg-amber-500/20 text-amber-400 border-amber-500/40"
                : "bg-muted/20 text-muted-foreground/50 border-border/30";
          return (
            <div
              key={tier}
              className="flex items-center gap-2 py-0.5"
              data-ocid={`cadence-row-${tier}`}
            >
              <span
                className={`text-[9px] font-mono font-bold w-16 shrink-0 ${tierCls}`}
              >
                {tierLabel(tier)}
              </span>
              <span className="text-[9px] font-mono text-muted-foreground/60 w-10 tabular-nums shrink-0">
                {formatMs(snap.targetCadenceMs)}
              </span>
              <span
                className={`text-[9px] font-mono font-semibold w-12 tabular-nums shrink-0 ${actualCls}`}
              >
                {formatMs(snap.actualCadenceMs)}
              </span>
              <span className="text-[9px] font-mono text-muted-foreground/50 w-14 tabular-nums shrink-0">
                {snap.avgComputeTimeMs > 0
                  ? `${snap.avgComputeTimeMs.toFixed(0)}ms avg`
                  : "—"}
              </span>
              <span
                className={`text-[8px] font-mono font-bold px-1.5 py-0.5 rounded border tabular-nums ${skippedCls}`}
              >
                {snap.skippedCycles} skip
              </span>
            </div>
          );
        })}
      </div>
      <div className="text-[8px] font-mono text-muted-foreground/30 mt-1.5">
        target · actual · avg compute · skipped cycles
      </div>
    </div>
  );
}

// ─── NEW PANEL 2: Backlog Status ──────────────────────────────────────────────

function BacklogStatusPanel({ physics }: { physics: TierPhysicsSnapshot[] }) {
  const ordered = [
    PriorityTier.CRITICAL,
    PriorityTier.HOT,
    PriorityTier.WARM,
    PriorityTier.COLD,
  ];
  const TIER_CAPACITY: Record<number, number> = {
    [PriorityTier.CRITICAL]: 3,
    [PriorityTier.HOT]: 8,
    [PriorityTier.WARM]: 30,
    [PriorityTier.COLD]: 100,
  };
  const snapByTier: Record<number, TierPhysicsSnapshot> = {};
  for (const snap of physics) snapByTier[Number(snap.tier)] = snap;

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-backlog"
    >
      <div className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase mb-2">
        Backlog Status
      </div>
      <div className="space-y-1.5">
        {ordered.map((tier) => {
          const snap = snapByTier[tier];
          const capacity = TIER_CAPACITY[tier] ?? 100;
          const depth = snap?.backlogDepth ?? 0;
          const pct = Math.min((depth / capacity) * 100, 100);
          const barCls =
            pct > 50
              ? "bg-red-500"
              : pct > 20
                ? "bg-amber-400"
                : "bg-emerald-500";
          const labelCls =
            pct > 50
              ? "text-red-400"
              : pct > 20
                ? "text-amber-400"
                : "text-emerald-400/70";
          return (
            <div
              key={tier}
              className="flex items-center gap-2"
              data-ocid={`backlog-row-${tier}`}
            >
              <span
                className={`text-[9px] font-mono font-bold w-16 shrink-0 ${tierBadgeClass(tier)}`}
              >
                {tierLabel(tier)}
              </span>
              <div className="flex-1 h-1.5 bg-border/30 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${barCls}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span
                className={`text-[9px] font-mono tabular-nums w-16 text-right shrink-0 ${labelCls}`}
              >
                {depth} / {capacity}
              </span>
            </div>
          );
        })}
      </div>
      <div className="text-[8px] font-mono text-muted-foreground/30 mt-1.5">
        pending / capacity · green &lt;20% · yellow 20–50% · red &gt;50%
      </div>
    </div>
  );
}

// ─── NEW PANEL 3: Deep-Compute Symbols (live poll) ────────────────────────────

function DeepComputeLivePanel({ symbols }: { symbols: SymbolData[] }) {
  const [deepSymbols, setDeepSymbols] = useState<string[]>(() =>
    metricsCollector.getDeepComputeSymbols(),
  );

  useEffect(() => {
    const id = setInterval(() => {
      setDeepSymbols(metricsCollector.getDeepComputeSymbols());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const symbolMap: Record<string, SymbolData> = {};
  for (const s of symbols) symbolMap[s.symbol] = s;

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-deep-compute-live"
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase">
          Currently in Deep Compute
        </span>
        <span className="text-[9px] font-mono text-muted-foreground/50 tabular-nums">
          {deepSymbols.length}
        </span>
      </div>
      {deepSymbols.length === 0 ? (
        <div className="text-[9px] font-mono text-muted-foreground/40 italic py-1">
          None — engine is between cycles
        </div>
      ) : (
        <div className="space-y-0.5 max-h-32 overflow-y-auto scrollbar-thin">
          {deepSymbols.map((sym) => {
            const s = symbolMap[sym];
            const tier = s?.priorityTier ?? PriorityTier.HOT;
            return (
              <div
                key={sym}
                className="flex items-center gap-2 px-1.5 py-0.5 rounded bg-muted/10 border border-border/20"
              >
                <span className="text-[9px] font-mono text-foreground flex-1 truncate">
                  {sym.replace("USDT", "")}
                </span>
                {s && (
                  <span className="text-[8px] font-mono text-muted-foreground/60 truncate max-w-[80px]">
                    {s.state}
                  </span>
                )}
                <span
                  className={`text-[8px] font-mono font-bold ${tierBadgeClass(tier)}`}
                >
                  {tierLabel(tier)}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── NEW PANEL 4: Discovery vs Decision Load ──────────────────────────────────

function DiscoveryDecisionPanel({ symbols }: { symbols: SymbolData[] }) {
  const counts = metricsCollector.getDiscoveryDecisionCounts(symbols);
  const pct = counts.decisionPct;
  const barCls =
    pct > 50
      ? "bg-red-500"
      : pct > 30
        ? "bg-orange-400"
        : pct > 15
          ? "bg-amber-400"
          : "bg-emerald-500";
  const pctCls =
    pct > 50
      ? "text-red-400"
      : pct > 30
        ? "text-orange-400"
        : pct > 15
          ? "text-amber-400"
          : "text-emerald-400";

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-discovery-decision"
    >
      <div className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase mb-2">
        Discovery vs Decision Load
      </div>
      <div className="flex items-stretch gap-3 mb-2">
        <div className="flex-1 text-center py-2 rounded bg-muted/20 border border-border/30">
          <div className="text-[8px] font-mono text-muted-foreground/60 uppercase tracking-wide">
            Discovery
          </div>
          <div className="text-lg font-mono font-bold text-muted-foreground tabular-nums">
            {counts.discoveryCount}
          </div>
        </div>
        <div className="flex-1 text-center py-2 rounded bg-muted/20 border border-border/30">
          <div className="text-[8px] font-mono text-muted-foreground/60 uppercase tracking-wide">
            Decision
          </div>
          <div className={`text-lg font-mono font-bold tabular-nums ${pctCls}`}>
            {counts.decisionCount}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 mb-1">
        <div className="flex-1 h-1.5 bg-border/30 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${barCls}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span
          className={`text-[9px] font-mono tabular-nums font-semibold w-10 text-right ${pctCls}`}
        >
          {pct.toFixed(1)}%
        </span>
      </div>
      <div className="text-[9px] font-mono text-muted-foreground/50">
        {counts.decisionCount} symbols in deep decision mode
      </div>
      <div className="text-[8px] font-mono text-muted-foreground/30 mt-0.5">
        green &lt;15% · yellow 15–30% · orange 30–50% · red &gt;50%
      </div>
    </div>
  );
}

// ─── NEW PANEL 5: Per-tier Staleness Report ───────────────────────────────────

function StalenessReportPanel({ symbols }: { symbols: SymbolData[] }) {
  const ordered = [
    PriorityTier.CRITICAL,
    PriorityTier.HOT,
    PriorityTier.WARM,
    PriorityTier.COLD,
  ];
  const staleCounts = metricsCollector.getPerTierStaleCounts(symbols);

  // Count total symbols per tier
  const tierTotals: Record<number, number> = {
    [PriorityTier.COLD]: 0,
    [PriorityTier.WARM]: 0,
    [PriorityTier.HOT]: 0,
    [PriorityTier.CRITICAL]: 0,
  };
  for (const s of symbols) {
    const tier = s.priorityTier ?? PriorityTier.COLD;
    tierTotals[tier] = (tierTotals[tier] ?? 0) + 1;
  }

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-staleness-report"
    >
      <div className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase mb-2">
        Staleness Report
      </div>
      <div className="space-y-0.5">
        {ordered.map((tier) => {
          const stale = staleCounts[tier] ?? 0;
          const total = tierTotals[tier] ?? 0;
          const stalePct = total > 0 ? (stale / total) * 100 : 0;
          const cls =
            stalePct >= 25
              ? "text-red-400"
              : stalePct >= 10
                ? "text-amber-400"
                : "text-emerald-400/70";
          return (
            <div
              key={tier}
              className="flex items-center gap-2 py-0.5"
              data-ocid={`stale-report-${tier}`}
            >
              <span
                className={`text-[9px] font-mono font-bold w-16 shrink-0 ${tierBadgeClass(tier)}`}
              >
                {tierLabel(tier)}
              </span>
              <span
                className={`text-[9px] font-mono font-semibold tabular-nums ${cls}`}
              >
                {stale} stale
              </span>
              <span className="text-[9px] font-mono text-muted-foreground/50 tabular-nums">
                / {total} total
              </span>
              <span
                className={`text-[8px] font-mono tabular-nums ml-auto ${cls}`}
              >
                {stalePct.toFixed(0)}%
              </span>
            </div>
          );
        })}
      </div>
      <div className="text-[8px] font-mono text-muted-foreground/30 mt-1.5">
        green &lt;10% · yellow 10–25% · red ≥25%
      </div>
    </div>
  );
}

// ─── NEW PANEL 6: Runtime Health & Unsafe Reasons ────────────────────────────

function RuntimeHealthDetailPanel({
  entryBlockReason,
}: {
  entryBlocked: boolean;
  entryBlockReason: string;
}) {
  const overallHealth = runtimeHealthManager.getOverallHealth();
  const isEntryPermitted = runtimeHealthManager.isEntryPermitted();
  const unsafeReasons = metricsCollector.getUnsafeReasons();

  const HEALTH_CAP: Record<RuntimeHealth, number> = {
    [RuntimeHealth.HEALTHY]: 100,
    [RuntimeHealth.MINOR_STALENESS]: 79,
    [RuntimeHealth.DEGRADED]: 59,
    [RuntimeHealth.UNSAFE]: 39,
  };
  const reliabilityCap = HEALTH_CAP[overallHealth];

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-runtime-health-detail"
    >
      <div className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase mb-2">
        Runtime Health &amp; Unsafe Reasons
      </div>
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <span
          className={`px-2 py-0.5 rounded border text-[9px] font-mono font-bold tracking-wider uppercase ${runtimeHealthBadgeClass(overallHealth)}`}
          data-ocid="detail-health-badge"
        >
          {overallHealth}
        </span>
        <span className="text-[9px] font-mono text-muted-foreground/60">
          Max reliability: {reliabilityCap}%
        </span>
      </div>
      <div className="mb-1.5">
        {isEntryPermitted ? (
          <span
            className="text-[9px] font-mono font-semibold text-emerald-400"
            data-ocid="detail-entry-status"
          >
            ✓ Entry PERMITTED
          </span>
        ) : (
          <span
            className="text-[9px] font-mono font-semibold text-red-400"
            data-ocid="detail-entry-status"
          >
            ⛔ Entry BLOCKED
          </span>
        )}
        {!isEntryPermitted && entryBlockReason && (
          <div className="text-[9px] font-mono text-red-400/70 mt-0.5 leading-snug">
            {entryBlockReason}
          </div>
        )}
      </div>
      <div className="mt-1">
        {unsafeReasons.length === 0 ? (
          <div className="text-[9px] font-mono text-emerald-400/70">
            No unsafe conditions detected
          </div>
        ) : (
          <div className="flex flex-wrap gap-1">
            {unsafeReasons.map((reason) => (
              <span
                key={reason}
                className="px-1.5 py-0.5 rounded border border-red-500/40 bg-red-500/10 text-[8px] font-mono text-red-400"
              >
                {reason}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Data Completeness Panel ──────────────────────────────────────────────────

function dataStateBadgeClass(state: DataState): string {
  switch (state) {
    case DataState.DATA_READY:
      return "bg-emerald-500/15 text-emerald-400 border-emerald-500/40";
    case DataState.DATA_DEGRADED:
      return "bg-amber-500/15 text-amber-400 border-amber-500/40";
    case DataState.DATA_PARTIAL:
      return "bg-orange-500/15 text-orange-400 border-orange-500/40";
    case DataState.DATA_BOOTSTRAPPING:
      return "bg-red-500/15 text-red-400 border-red-500/40";
    case DataState.DATA_STALE:
      return "bg-muted/30 text-muted-foreground/60 border-border/40";
  }
}

function dataStateLabel(state: DataState): string {
  switch (state) {
    case DataState.DATA_READY:
      return "Ready";
    case DataState.DATA_DEGRADED:
      return "Degraded";
    case DataState.DATA_PARTIAL:
      return "Partial";
    case DataState.DATA_BOOTSTRAPPING:
      return "Bootstrap";
    case DataState.DATA_STALE:
      return "Stale";
  }
}

function DataCompletenessPanel({
  symbols,
}: { symbols: Record<string, SymbolData> }) {
  const stats = useMemo(() => selectDataCompletionStats(symbols), [symbols]);
  const total = stats.totalSymbols || 1;

  const stateOrder: DataState[] = [
    DataState.DATA_READY,
    DataState.DATA_DEGRADED,
    DataState.DATA_PARTIAL,
    DataState.DATA_BOOTSTRAPPING,
    DataState.DATA_STALE,
  ];

  return (
    <div
      className="rounded border border-border/40 bg-card/40 px-3 py-2"
      data-ocid="panel-data-completeness"
    >
      <div className="text-[9px] font-mono font-bold tracking-[0.15em] text-muted-foreground uppercase mb-2">
        Data Completeness
      </div>

      {/* Row 1 — DataState breakdown badges */}
      <div className="flex flex-wrap gap-1 mb-2">
        {stateOrder.map((state) => {
          const count = stats.dataStateBreakdown[state] ?? 0;
          return (
            <span
              key={state}
              className={`px-1.5 py-0.5 rounded border text-[8px] font-mono font-bold tabular-nums ${dataStateBadgeClass(state)}`}
              data-ocid={`data-state-badge-${state.toLowerCase()}`}
            >
              {dataStateLabel(state)}: {count}
            </span>
          );
        })}
      </div>

      {/* Row 2 — Per-timeframe readiness */}
      <div className="flex items-center gap-3 py-1.5 border-t border-border/30 mb-1.5">
        <span className="text-[9px] font-mono text-muted-foreground/60 w-20 shrink-0">
          TF Readiness
        </span>
        <div className="flex items-center gap-2 flex-wrap">
          {(
            [
              { label: "15m", count: stats.tf15mReadyCount },
              { label: "5m", count: stats.tf5mReadyCount },
              { label: "1m", count: stats.tf1mReadyCount },
            ] as const
          ).map(({ label, count }) => {
            const pct = Math.round((count / total) * 100);
            const cls =
              pct >= 90
                ? "text-emerald-400"
                : pct >= 70
                  ? "text-amber-400"
                  : "text-red-400";
            return (
              <span
                key={label}
                className={`text-[9px] font-mono tabular-nums font-semibold ${cls}`}
                data-ocid={`tf-ready-${label}`}
              >
                {label}: {count}/{stats.totalSymbols}
              </span>
            );
          })}
        </div>
      </div>

      {/* Row 3 — Ranking gate counts */}
      <div className="flex items-center gap-3 py-1.5 border-t border-border/30 mb-1">
        <span className="text-[9px] font-mono text-muted-foreground/60 w-20 shrink-0">
          Ranking Gate
        </span>
        <span
          className="text-[9px] font-mono font-semibold text-emerald-400 tabular-nums"
          data-ocid="eligible-for-ranking"
        >
          Eligible: {stats.eligibleForRankingCount}
        </span>
        <span
          className={`text-[9px] font-mono font-semibold tabular-nums ${stats.excludedFromRankingCount > 0 ? "text-amber-400" : "text-muted-foreground/40"}`}
          data-ocid="excluded-from-ranking"
        >
          Excluded: {stats.excludedFromRankingCount}
        </span>
      </div>

      {/* Row 4 — Stale by tier */}
      <div className="flex items-center gap-3 pt-1.5 border-t border-border/30">
        <span className="text-[9px] font-mono text-muted-foreground/60 w-20 shrink-0">
          Stale by tier
        </span>
        <div className="flex items-center gap-2 flex-wrap">
          {(
            [
              { label: "CRIT", key: "CRITICAL" },
              { label: "HOT", key: "HOT" },
              { label: "WARM", key: "WARM" },
              { label: "COLD", key: "COLD" },
            ] as const
          ).map(({ label, key }) => {
            const count = stats.staleCountByTier[key] ?? 0;
            return (
              <span
                key={key}
                className={`text-[9px] font-mono tabular-nums ${count > 0 ? "text-amber-400 font-semibold" : "text-muted-foreground/40"}`}
              >
                {label}: {count}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function DiagnosticsTab() {
  const diagnostics = useD64Store((s) => s.diagnostics);
  const isPolling = useD64Store((s) => s.isPolling);
  const isMockMode = useD64Store((s) => s.isMockMode);
  const symbols = useD64Store((s) => s.symbols);
  const clearErrors = useD64Store((s) => s.clearErrors);
  const diagnosticPhysics = useD64Store((s) => s.diagnosticPhysics);
  const entryBlocked = useD64Store((s) => s.entryBlocked);
  const entryBlockReason = useD64Store((s) => s.entryBlockReason);

  // Live refresh for engine health + metrics (1s interval)
  const [engineMetrics, setEngineMetrics] = useState<RuntimeMetrics>(() =>
    metricsCollector.getMetrics(),
  );
  const [engineHealthTick, setEngineHealthTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setEngineMetrics(metricsCollector.getMetrics());
      setEngineHealthTick((t) => t + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []);

  void engineHealthTick; // forces EngineHealthSection re-render

  const symbolList = Object.values(symbols);
  const staleCount = diagnostics.staleSymbols?.length ?? 0;
  const errorCount = diagnostics.errors?.length ?? 0;
  const lowRelCount = diagnostics.lowReliabilitySymbols?.length ?? 0;

  const health = determineHealth(
    isMockMode,
    staleCount,
    errorCount,
    lowRelCount,
  );

  // HOT/CRITICAL symbols for freshness section
  const hotSymbols = symbolList
    .filter(
      (s) =>
        s.state === SymbolState.IGNITION ||
        s.state === SymbolState.EXPANSION_ACTIVE ||
        s.state === SymbolState.ENTRY_NOW ||
        s.state === SymbolState.CONTINUATION_BUILD ||
        s.state === SymbolState.SECONDARY_IGNITION,
    )
    .sort((a, b) => b.holdCoeff - a.holdCoeff)
    .slice(0, 6);

  // Top 5 by entryCoeff
  const topEntry = [...symbolList]
    .sort((a, b) => b.entryCoeff - a.entryCoeff)
    .slice(0, 5)
    .map((s) => ({ symbol: s.symbol, score: s.entryCoeff }));

  // Top 5 by holdCoeff (post-entry states only)
  const topHold = [...symbolList]
    .filter((s) => POST_ENTRY_STATES.has(s.state))
    .sort((a, b) => b.holdCoeff - a.holdCoeff)
    .slice(0, 5)
    .map((s) => ({ symbol: s.symbol, score: s.holdCoeff }));

  // Coefficient conflicts
  const conflicts = symbolList.filter(
    (s) => s.entryCoeff > 70 && s.exitCoeff > 45,
  );

  // Use store physics if available, fall back to empty
  const physicsData: TierPhysicsSnapshot[] = diagnosticPhysics?.length
    ? diagnosticPhysics
    : (diagnostics.diagnosticPhysics ?? []);

  return (
    <div className="pb-8 scrollbar-thin" data-ocid="diagnostics-tab">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="px-4 pt-4 pb-3 border-b border-border flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xs font-mono font-bold tracking-[0.25em] text-foreground uppercase">
            DIAGNOSTICS
          </h1>
          <p className="text-[9px] font-mono text-muted-foreground/60 mt-0.5">
            Runtime physics · Signal integrity · Engine health
          </p>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {isMockMode && (
            <span className="px-2 py-0.5 rounded border text-[9px] font-mono font-bold tracking-wider bg-blue-500/15 text-blue-400 border-blue-500/40 uppercase">
              MOCK MODE
            </span>
          )}
          <span
            className={`px-2 py-0.5 rounded border text-[9px] font-mono font-bold tracking-wider uppercase ${healthBadgeClass(health)}`}
            data-ocid="diagnostics-health-badge"
          >
            {health}
          </span>
        </div>
      </div>

      {/* ── Polling status bar ────────────────────────────────────────────── */}
      <div
        className={`px-4 py-1.5 border-b border-border/50 flex items-center gap-2 ${
          isPolling ? "bg-primary/5" : "bg-muted/30"
        }`}
      >
        <span
          className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${isPolling ? "bg-primary pulse-live" : "bg-muted-foreground"}`}
        />
        <span className="text-[9px] font-mono text-muted-foreground truncate">
          {isPolling
            ? `Engine active · Last poll: ${formatTimestamp(diagnostics.lastPollAt)}`
            : "Engine stopped"}
        </span>
      </div>

      <div className="px-4">
        {/* ── SECTION: Entry Blocked Banner ─────────────────────────────────── */}
        {entryBlocked && (
          <div className="mt-3">
            <EntryBlockedBanner
              entryBlocked={entryBlocked}
              entryBlockReason={entryBlockReason}
            />
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════════
            PRIMARY: RUNTIME PHYSICS — shown first, this is the main new section
        ══════════════════════════════════════════════════════════════════════ */}
        <SectionTitle title="Runtime Physics" />
        <div className="py-1">
          <RuntimePhysicsTable physics={physicsData} />
        </div>

        {/* ── Runtime Health Summary Card ───────────────────────────────────── */}
        <SectionTitle title="Runtime Health" />
        <div className="py-1">
          <RuntimeHealthSummaryCard entryBlockReason={entryBlockReason} />
        </div>

        {/* ── Per-tier health (last run + missed cycles) ────────────────────── */}
        <EngineHealthPerTierTable />

        {/* ── Stale Counts per tier ──────────────────────────────────────────── */}
        <SectionTitle
          title="Stale Counts"
          count={symbolList.filter((s) => s.isStale).length}
        />
        <StaleCountsSection symbols={symbolList} />

        {/* ── Deep Compute Symbols (HOT/CRITICAL) ───────────────────────────── */}
        <SectionTitle
          title="Deep Compute Symbols"
          count={
            symbolList.filter(
              (s) =>
                s.priorityTier === PriorityTier.HOT ||
                s.priorityTier === PriorityTier.CRITICAL,
            ).length
          }
        />
        <DeepComputeSymbols symbols={symbolList} />

        {/* ── Event Emission Stats ──────────────────────────────────────────── */}
        <SectionTitle title="Event Emission" />
        <EventEmissionStats metrics={engineMetrics} />

        {/* ── Runtime Truth (polling metadata) ──────────────────────────────── */}
        <SectionTitle title="Runtime Truth" />
        <MetricRow
          label="Last Poll"
          value={formatTimestamp(diagnostics.lastPollAt)}
          valueClass="text-foreground tabular-nums font-mono"
        />
        <MetricRow
          label="Poll Latency"
          value={diagnostics.pollLatency ? `${diagnostics.pollLatency}ms` : "—"}
          valueClass={latencyColor(diagnostics.pollLatency)}
        />
        <MetricRow
          label="Symbols Tracked"
          value={diagnostics.symbolCount || symbolList.length}
          valueClass="text-foreground"
        />
        <MetricRow
          label="Events Logged"
          value={diagnostics.totalEvents}
          valueClass="text-foreground"
        />
        <MetricRow
          label="Mode"
          value={isMockMode ? "MOCK SIMULATION" : "LIVE"}
          valueClass={
            isMockMode
              ? "text-blue-400 font-bold"
              : "text-emerald-400 font-bold"
          }
        />
        <MetricRow
          label="Loop Cycles"
          value={diagnostics.loopCycle ?? 0}
          valueClass="text-muted-foreground"
        />

        {isMockMode && (
          <div className="mt-2 px-2 py-1.5 rounded border border-blue-500/20 bg-blue-500/5">
            <p className="text-[9px] font-mono text-blue-400/70 leading-relaxed">
              Using simulated data for preview. Connect to real Binance API for
              live operation.
            </p>
          </div>
        )}

        {/* ── HOT Symbol Freshness ─────────────────────────────────────────── */}
        {hotSymbols.length > 0 && (
          <>
            <SectionTitle
              title="HOT Symbol Freshness"
              count={hotSymbols.length}
            />
            <div className="py-1 space-y-0.5">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[8px] font-mono text-muted-foreground/40 uppercase tracking-wide">
                  Symbol
                </span>
                <span className="text-[8px] font-mono text-muted-foreground/40 uppercase tracking-wide">
                  Last updated
                </span>
              </div>
              {hotSymbols.map((sym) => (
                <HotSymbolStalenessBar key={sym.symbol} sym={sym} />
              ))}
              <div className="text-[8px] font-mono text-muted-foreground/30 mt-1">
                Green &lt;5s · Yellow 5–10s · Red &gt;10s
              </div>
            </div>
          </>
        )}

        {/* ── Symbol Universe ─────────────────────────────────────────────── */}
        <SectionTitle title="Symbol Universe" count={symbolList.length} />
        {/* ── Data Completeness ─────────────────────────────────────────────── */}
        <div className="py-1" data-ocid="section-data-completeness">
          <DataCompletenessPanel symbols={symbols} />
        </div>
        <StateDistributionTable symbols={symbolList} />
        <div className="grid grid-cols-2 gap-3 mt-2">
          <TopCoeffList items={topEntry} label="Top 5 · EntryCoeff" />
          {topHold.length > 0 && (
            <TopCoeffList items={topHold} label="Top 5 · HoldCoeff" />
          )}
        </div>

        {/* ── Data Staleness ───────────────────────────────────────────────── */}
        <SectionTitle title="Data Staleness" count={staleCount} />
        <StaleSymbolsSection
          staleSymbols={diagnostics.staleSymbols ?? []}
          isMockMode={isMockMode}
        />

        {/* ── Confidence Degradation ───────────────────────────────────────── */}
        <SectionTitle title="Confidence Degradation" count={lowRelCount} />
        {lowRelCount === 0 ? (
          <EmptyState msg="All symbols showing adequate signal reliability." />
        ) : (
          <div
            className="space-y-1 py-1"
            data-ocid="diagnostics-low-reliability"
          >
            {diagnostics.lowReliabilitySymbols.map((s) => (
              <div
                key={s.symbol}
                className="px-2 py-1.5 rounded border border-orange-500/25 bg-orange-500/5"
              >
                <div className="flex justify-between items-center mb-0.5">
                  <span className="text-[10px] font-mono font-bold text-orange-400">
                    {s.symbol.replace("USDT", "")}
                  </span>
                  <span className="text-[9px] font-mono font-bold text-orange-400/80 tabular-nums">
                    REL {Math.round(s.reliabilityScore)}
                  </span>
                </div>
                <div className="text-[9px] font-mono text-muted-foreground/70 leading-relaxed">
                  {s.reason}
                </div>
                <div className="text-[8px] font-mono text-orange-400/50 mt-0.5">
                  → Reduce position sizing or skip entry
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Engine Metrics ───────────────────────────────────────────────── */}
        <SectionTitle title="Engine Metrics" />
        <EngineMetricsSection metrics={engineMetrics} />

        {/* ── State Oscillations ─────────────────────────────────────────── */}
        <SectionTitle
          title="State Oscillations"
          count={diagnostics.stateOscillations?.length ?? 0}
        />
        {(diagnostics.stateOscillations?.length ?? 0) === 0 ? (
          <EmptyState msg="No unstable state patterns detected." />
        ) : (
          <div
            className="space-y-0.5 py-1"
            data-ocid="diagnostics-oscillations"
          >
            {diagnostics.stateOscillations.map((o) => (
              <div
                key={o.symbol}
                className="flex justify-between items-center px-2 py-1 rounded border border-amber-500/25 bg-amber-500/5"
              >
                <div>
                  <span className="text-[10px] font-mono font-bold text-amber-400">
                    {o.symbol.replace("USDT", "")}
                  </span>
                  <span className="text-[9px] font-mono text-muted-foreground/60 ml-2">
                    noisy setup
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[9px] font-mono text-amber-400/80 tabular-nums">
                    {o.transitions}× transitions
                  </span>
                  <div className="text-[8px] font-mono text-amber-400/40">
                    5m window
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Coefficient Conflicts ────────────────────────────────────────── */}
        <SectionTitle title="Coefficient Conflicts" count={conflicts.length} />
        {conflicts.length === 0 ? (
          <EmptyState msg="No conflicting signals detected." />
        ) : (
          <div className="space-y-0.5 py-1" data-ocid="diagnostics-conflicts">
            {conflicts.map((s) => (
              <div
                key={s.symbol}
                className="px-2 py-1.5 rounded border border-red-500/25 bg-red-500/5"
              >
                <div className="flex justify-between items-center mb-0.5">
                  <span className="text-[10px] font-mono font-bold text-red-400">
                    {s.symbol.replace("USDT", "")}
                  </span>
                  <span className="text-[8px] font-mono text-red-400/60 uppercase tracking-wide">
                    Mixed signals
                  </span>
                </div>
                <div className="flex gap-3 text-[9px] font-mono tabular-nums">
                  <span className="text-primary">
                    ENTRY {s.entryCoeff.toFixed(1)}
                  </span>
                  <span className="text-muted-foreground/40">vs</span>
                  <span className="text-red-400">
                    EXIT {s.exitCoeff.toFixed(1)}
                  </span>
                </div>
                <div className="text-[8px] font-mono text-red-400/50 mt-0.5">
                  → Use caution — both entry and exit pressure active
                  simultaneously
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Error Log ────────────────────────────────────────────────────── */}
        <SectionTitle
          title="Error Log"
          count={diagnostics.errors?.length ?? 0}
        />
        <div className="flex justify-between items-center mb-1">
          <span className="text-[9px] font-mono text-muted-foreground/50">
            Last 20 entries · auto-cleared on cycle
          </span>
          {(diagnostics.errors?.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => clearErrors()}
              className="text-[9px] font-mono text-muted-foreground/60 hover:text-foreground border border-border/50 hover:border-border px-2 py-0.5 rounded transition-smooth"
              data-ocid="diagnostics-clear-errors"
            >
              Clear
            </button>
          )}
        </div>
        {(diagnostics.errors?.length ?? 0) === 0 ? (
          <EmptyState msg="No errors recorded." />
        ) : (
          <div
            className="space-y-0.5 py-1 max-h-40 overflow-y-auto scrollbar-thin"
            data-ocid="diagnostics-errors"
          >
            {diagnostics.errors.slice(0, 20).map((err, i) => {
              const tsMatch = err.match(/^\[(\d+)\]/);
              const ts = tsMatch ? Number(tsMatch[1]) : 0;
              const msg = tsMatch ? err.slice(tsMatch[0].length).trim() : err;
              return (
                <div
                  key={err}
                  className="flex gap-2 items-start px-2 py-1 rounded bg-destructive/5 border border-destructive/20"
                >
                  <span className="text-[8px] font-mono text-destructive/50 flex-shrink-0 mt-0.5 tabular-nums">
                    {ts ? formatErrorTimestamp(ts) : `#${i + 1}`}
                  </span>
                  <span className="text-[9px] font-mono text-destructive/80 leading-relaxed break-all min-w-0">
                    {msg || err}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════════
            COMPLETED-CYCLE TRUTH PANELS — 6 new panels below
        ══════════════════════════════════════════════════════════════════════ */}
        <SectionTitle title="Completed-Cycle Truth" />
        <div
          className="space-y-2 py-1"
          data-ocid="completed-cycle-truth-panels"
        >
          {/* Panel 1: Tier Cadence Truth */}
          <TierCadenceTruthPanel physics={physicsData} />
          {/* Panel 2: Backlog Status */}
          <BacklogStatusPanel physics={physicsData} />
          {/* Panel 3: Deep-Compute Live */}
          <DeepComputeLivePanel symbols={symbolList} />
          {/* Panel 4: Discovery vs Decision */}
          <DiscoveryDecisionPanel symbols={symbolList} />
          {/* Panel 5: Staleness Report */}
          <StalenessReportPanel symbols={symbolList} />
          {/* Panel 6: Runtime Health & Unsafe Reasons */}
          <RuntimeHealthDetailPanel
            entryBlocked={entryBlocked}
            entryBlockReason={entryBlockReason}
          />
        </div>

        {/* ── System ───────────────────────────────────────────────────────── */}
        <SectionTitle title="System" />
        <MetricRow
          label="Data Source"
          value={isMockMode ? "Mock Engine" : "Binance USDT-M REST"}
        />
        <MetricRow
          label="CRITICAL tier target"
          value="500ms"
          valueClass="text-muted-foreground/70"
        />
        <MetricRow
          label="HOT tier target"
          value="1.5s"
          valueClass="text-muted-foreground/70"
        />
        <MetricRow
          label="WARM tier target"
          value="5s"
          valueClass="text-muted-foreground/70"
        />
        <MetricRow
          label="COLD tier target"
          value="30s"
          valueClass="text-muted-foreground/70"
        />
        <MetricRow
          label="Event Buffer"
          value="100 (ring buffer)"
          valueClass="text-muted-foreground/70"
        />
        <MetricRow
          label="Timeframes"
          value="15m / 5m / 1m"
          valueClass="text-muted-foreground/70"
        />

        <div className="pt-5 pb-2 text-[8px] font-mono text-muted-foreground/30 text-center tracking-widest">
          D64 LONG RELEASE CAPTURE ENGINE · DIAGNOSTICS v2
        </div>
      </div>
    </div>
  );
}
