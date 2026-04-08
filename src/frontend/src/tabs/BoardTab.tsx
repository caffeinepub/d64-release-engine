import { type ReactNode, memo, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { StateBadge } from "../components/StateBadge";
import {
  selectBlowOffWarnings,
  selectContinuationBuildCandidates,
  selectMacroContextData,
  selectTopActionableCandidates,
  selectTopPressureCandidates,
} from "../engine/selectors";
import { useThrottledValue } from "../hooks/useThrottledValue";
import { useD64Store } from "../store/d64Store";
import type { SymbolData } from "../types/d64";
import {
  Action,
  type DataState,
  PostEntryAction,
  SymbolState,
} from "../types/d64";

// ─── Utilities ─────────────────────────────────────────────────────────────────

function formatPrice(price: number): string {
  if (price >= 1000)
    return price.toLocaleString("en-US", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  if (price >= 1) return price.toFixed(3);
  if (price >= 0.01) return price.toFixed(5);
  return price.toFixed(7);
}

function formatTimeInState(stateChangedAt: number): string {
  const ms = Date.now() - stateChangedAt;
  if (ms < 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

function coeffColor(score: number): string {
  if (score >= 80) return "text-emerald-400";
  if (score >= 60) return "text-amber-400";
  return "text-destructive";
}

function actionLabel(action: Action): string {
  const map: Record<Action, string> = {
    [Action.IGNORE]: "IGNORE",
    [Action.WATCH]: "WATCH",
    [Action.PREPARE]: "PREPARE",
    [Action.AWAIT_TRIGGER]: "AWAIT TRIGGER",
    [Action.ENTRY_NOW]: "⚡ ENTRY NOW",
  };
  return map[action] ?? action;
}

function postActionLabel(pa: PostEntryAction | null): string {
  if (!pa) return "—";
  const map: Record<PostEntryAction, string> = {
    [PostEntryAction.HOLD]: "HOLD",
    [PostEntryAction.HOLD_AGGRESSIVELY]: "⚡ HOLD AGGRESSIVELY",
    [PostEntryAction.MONITOR_CONTINUATION]: "↻ MONITOR CONTINUATION",
    [PostEntryAction.MONITOR_EXHAUSTION]: "⚠ MONITOR EXHAUSTION",
    [PostEntryAction.EXIT_PRESSURE]: "⚠ EXIT PRESSURE",
    [PostEntryAction.EXIT_NOW]: "🔴 EXIT NOW",
  };
  return map[pa] ?? pa;
}

function actionColor(action: Action): string {
  if (action === Action.ENTRY_NOW) return "text-emerald-400";
  if (action === Action.AWAIT_TRIGGER) return "text-amber-400";
  if (action === Action.PREPARE) return "text-blue-400";
  return "text-muted-foreground";
}

function postActionColor(pa: PostEntryAction | null): string {
  if (!pa) return "text-muted-foreground";
  if (pa === PostEntryAction.EXIT_NOW) return "text-destructive";
  if (pa === PostEntryAction.EXIT_PRESSURE) return "text-orange-400";
  if (pa === PostEntryAction.MONITOR_EXHAUSTION) return "text-amber-400";
  if (pa === PostEntryAction.HOLD_AGGRESSIVELY) return "text-emerald-400";
  return "text-muted-foreground";
}

/** Trend direction derived from 24h change */
function trendDir(change: number): { label: string; cls: string } {
  if (change > 1.5) return { label: "↑ UP", cls: "text-emerald-400" };
  if (change < -1.5) return { label: "↓ DOWN", cls: "text-destructive" };
  return { label: "→ SIDE", cls: "text-muted-foreground" };
}

// ─── Pressure Card ─────────────────────────────────────────────────────────────

interface PressureCardProps {
  data: SymbolData;
  isSelected: boolean;
  onSelect: () => void;
}

/** Maps a data gate reason to a compact display label. */
function dataGateTag(reason: string): string {
  if (!reason || reason === "all timeframes ready") return "";
  return reason.length > 32 ? `${reason.slice(0, 30)}…` : reason;
}

const PressureCard = memo(function PressureCard({
  data,
  isSelected,
  onSelect,
}: PressureCardProps) {
  const changePos = data.change24h >= 0;
  const displaySym = data.symbol.replace("USDT", "");

  // Derive data-gate reason tag — only show if something is incomplete
  const gateReason =
    data.dataGateResult && !data.dataGateResult.passed
      ? dataGateTag(data.dataGateResult.reason)
      : "";

  return (
    <button
      type="button"
      onClick={onSelect}
      data-ocid={`pressure-card-${data.symbol.toLowerCase()}`}
      className={[
        "w-full text-left rounded-sm border transition-all duration-100",
        "bg-card hover:bg-muted/20 active:scale-[0.99]",
        data.isStale
          ? "border-yellow-800/40"
          : isSelected
            ? "border-primary shadow-sm shadow-primary/20"
            : "border-border hover:border-border/80",
      ].join(" ")}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono font-bold text-sm text-foreground tracking-wide">
              {displaySym}
              <span className="text-muted-foreground font-normal text-[10px]">
                /USDT
              </span>
            </span>
            <StateBadge state={data.state} size="sm" />
            {data.isStale && (
              <span className="text-[8px] font-mono text-yellow-600/80 border border-yellow-700/30 rounded px-1">
                ⊘ stale
              </span>
            )}
          </div>
          {/* Data gate reason — replaces vague REL 0 */}
          {gateReason && (
            <div className="mt-0.5">
              <span className="text-[8px] font-mono text-muted-foreground/50 border border-muted-foreground/20 rounded px-1 py-px">
                ⚠ {gateReason}
              </span>
            </div>
          )}
          <div className="flex items-center gap-2 mt-0.5">
            <span className="font-mono text-xs text-foreground tabular-nums">
              {formatPrice(data.price)}
            </span>
            <span
              className={`font-mono text-[10px] tabular-nums ${changePos ? "text-emerald-400" : "text-destructive"}`}
            >
              {changePos ? "+" : ""}
              {data.change24h.toFixed(2)}%
            </span>
          </div>
        </div>
        <div className="shrink-0 flex flex-col items-center">
          <span className="text-[8px] font-mono text-muted-foreground uppercase tracking-widest">
            ENTRY
          </span>
          <span
            className={`font-mono font-bold text-xl tabular-nums leading-tight ${coeffColor(data.entryCoeff)}`}
          >
            {Math.round(data.entryCoeff)}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between px-3 pb-2 border-t border-border/40 mt-0.5 pt-1.5">
        <span
          className={`text-[10px] font-mono font-semibold tracking-wide ${actionColor(data.action)}`}
        >
          {actionLabel(data.action)}
        </span>
        <div className="flex items-center gap-2">
          {data.stateReason && (
            <span className="text-[9px] font-mono text-muted-foreground/60 truncate max-w-[100px]">
              {data.stateReason}
            </span>
          )}
          <span className="text-[9px] font-mono text-muted-foreground tabular-nums">
            {formatTimeInState(data.stateChangedAt)}
          </span>
        </div>
      </div>
    </button>
  );
});

// ─── Actionable Card ───────────────────────────────────────────────────────────

interface ActionableCardProps {
  data: SymbolData;
  isSelected: boolean;
  onSelect: () => void;
}

const ActionableCard = memo(function ActionableCard({
  data,
  isSelected,
  onSelect,
}: ActionableCardProps) {
  const displaySym = data.symbol.replace("USDT", "");
  const showExit = data.exitCoeff > 44;

  return (
    <button
      type="button"
      onClick={onSelect}
      data-ocid={`actionable-card-${data.symbol.toLowerCase()}`}
      className={[
        "w-full text-left rounded-sm border transition-all duration-100",
        "bg-card hover:bg-muted/20 active:scale-[0.99]",
        data.isStale
          ? "border-yellow-800/40"
          : isSelected
            ? "border-primary shadow-sm shadow-primary/20"
            : "border-border hover:border-border/80",
      ].join(" ")}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono font-bold text-sm text-foreground tracking-wide">
              {displaySym}
              <span className="text-muted-foreground font-normal text-[10px]">
                /USDT
              </span>
            </span>
            <StateBadge state={data.state} size="sm" />
            {data.isStale && (
              <span className="text-[8px] font-mono text-yellow-600/80 border border-yellow-700/30 rounded px-1">
                ⊘ stale
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5">
            <span className="font-mono text-xs text-foreground tabular-nums">
              {formatPrice(data.price)}
            </span>
          </div>
        </div>
        <div className="shrink-0 flex items-center gap-3">
          {showExit && (
            <div className="flex flex-col items-center">
              <span className="text-[8px] font-mono text-muted-foreground uppercase tracking-widest">
                EXIT
              </span>
              <span className="font-mono font-semibold text-sm tabular-nums leading-tight text-destructive">
                {Math.round(data.exitCoeff)}
              </span>
            </div>
          )}
          <div className="flex flex-col items-center">
            <span className="text-[8px] font-mono text-muted-foreground uppercase tracking-widest">
              HOLD
            </span>
            <span
              className={`font-mono font-bold text-xl tabular-nums leading-tight ${coeffColor(data.holdCoeff)}`}
            >
              {Math.round(data.holdCoeff)}
            </span>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between px-3 pb-2 border-t border-border/40 mt-0.5 pt-1.5">
        <span
          className={`text-[10px] font-mono font-semibold tracking-wide ${postActionColor(data.postEntryAction)}`}
        >
          {postActionLabel(data.postEntryAction)}
        </span>
        <span className="text-[9px] font-mono text-muted-foreground tabular-nums">
          {formatTimeInState(data.stateChangedAt)}
        </span>
      </div>
    </button>
  );
});

// ─── Continuation Card ─────────────────────────────────────────────────────────

const ContinuationCard = memo(function ContinuationCard({
  data,
  isSelected,
  onSelect,
}: PressureCardProps) {
  const displaySym = data.symbol.replace("USDT", "");
  return (
    <button
      type="button"
      onClick={onSelect}
      data-ocid={`continuation-card-${data.symbol.toLowerCase()}`}
      className={[
        "w-full text-left rounded-sm border transition-all duration-100",
        "bg-card hover:bg-muted/20 active:scale-[0.99]",
        data.isStale
          ? "border-yellow-800/40"
          : isSelected
            ? "border-cyan-500/60 shadow-sm shadow-cyan-500/10"
            : "border-border hover:border-border/80",
      ].join(" ")}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono font-bold text-sm text-foreground tracking-wide">
              {displaySym}
              <span className="text-muted-foreground font-normal text-[10px]">
                /USDT
              </span>
            </span>
            <StateBadge state={data.state} size="sm" />
          </div>
          <span className="font-mono text-xs text-foreground tabular-nums mt-0.5 block">
            {formatPrice(data.price)}
          </span>
        </div>
        <div className="shrink-0 flex flex-col items-center">
          <span className="text-[8px] font-mono text-muted-foreground uppercase tracking-widest">
            CONT
          </span>
          <span
            className={`font-mono font-bold text-xl tabular-nums leading-tight ${coeffColor(data.continuationCoeff)}`}
          >
            {Math.round(data.continuationCoeff)}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between px-3 pb-2 border-t border-border/40 mt-0.5 pt-1.5">
        <span className="text-[10px] font-mono text-cyan-400 font-semibold tracking-wide">
          ↻ CONTINUATION BUILD
        </span>
        <span className="text-[9px] font-mono text-muted-foreground tabular-nums">
          {formatTimeInState(data.stateChangedAt)}
        </span>
      </div>
    </button>
  );
});

// ─── Blow-Off Card ─────────────────────────────────────────────────────────────

const BlowOffCard = memo(function BlowOffCard({
  data,
  isSelected,
  onSelect,
}: PressureCardProps) {
  const displaySym = data.symbol.replace("USDT", "");
  const isExhaust = data.state === SymbolState.EXHAUST_RISK;
  return (
    <button
      type="button"
      onClick={onSelect}
      data-ocid={`blowoff-card-${data.symbol.toLowerCase()}`}
      className={[
        "w-full text-left rounded-sm border transition-all duration-100",
        "bg-card hover:bg-muted/20 active:scale-[0.99]",
        isExhaust ? "border-destructive/40" : "border-orange-700/40",
        isSelected ? "shadow-sm shadow-orange-500/10" : "",
      ].join(" ")}
    >
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-mono font-bold text-sm text-foreground tracking-wide">
              {displaySym}
              <span className="text-muted-foreground font-normal text-[10px]">
                /USDT
              </span>
            </span>
            <StateBadge state={data.state} size="sm" />
          </div>
          <span className="font-mono text-xs text-foreground tabular-nums mt-0.5 block">
            {formatPrice(data.price)}
          </span>
        </div>
        <div className="shrink-0 flex flex-col items-center">
          <span className="text-[8px] font-mono text-muted-foreground uppercase tracking-widest">
            RISK
          </span>
          <span className="font-mono font-bold text-xl tabular-nums leading-tight text-orange-400">
            {Math.round(data.blowOffRisk)}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between px-3 pb-2 border-t border-border/40 mt-0.5 pt-1.5">
        <span
          className={`text-[10px] font-mono font-semibold tracking-wide ${isExhaust ? "text-destructive" : "text-orange-400"}`}
        >
          {isExhaust ? "⚠ EXHAUST RISK" : "⚠ BLOW-OFF RISK"}
        </span>
        <span className="text-[9px] font-mono text-muted-foreground tabular-nums">
          {formatTimeInState(data.stateChangedAt)}
        </span>
      </div>
    </button>
  );
});

// ─── Macro Context Card ────────────────────────────────────────────────────────

const MacroCard = memo(function MacroCard({
  data,
  isSelected,
  onSelect,
}: PressureCardProps) {
  const displaySym = data.symbol.replace("USDT", "");
  const trend = trendDir(data.change24h);
  return (
    <button
      type="button"
      onClick={onSelect}
      data-ocid={`macro-card-${data.symbol.toLowerCase()}`}
      className={[
        "flex items-center gap-3 px-3 py-2 rounded-sm border transition-all duration-100",
        "hover:bg-muted/20 active:scale-[0.99]",
        isSelected
          ? "border-primary/40 bg-muted/10"
          : "border-border/30 bg-transparent",
      ].join(" ")}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="font-mono font-bold text-xs text-foreground tracking-wide">
            {displaySym}
          </span>
          <StateBadge state={data.state} size="sm" />
        </div>
        <span className="font-mono text-[10px] text-foreground tabular-nums mt-0.5 block">
          {formatPrice(data.price)}
        </span>
      </div>
      <div className="shrink-0 text-right">
        <span className={`font-mono text-[9px] font-semibold ${trend.cls}`}>
          {trend.label}
        </span>
        <div
          className={`font-mono text-[9px] tabular-nums ${data.change24h >= 0 ? "text-emerald-400" : "text-destructive"}`}
        >
          {data.change24h >= 0 ? "+" : ""}
          {data.change24h.toFixed(2)}%
        </div>
      </div>
    </button>
  );
});

// ─── Section Header ────────────────────────────────────────────────────────────

interface SectionHeaderProps {
  title: string;
  count: number;
  maxCount?: number;
  badge?: ReactNode;
}

function SectionHeader({
  title,
  count,
  maxCount = 10,
  badge,
}: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between px-3 py-2 bg-muted/20 border-b border-border">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-[10px] font-mono font-bold tracking-widest text-foreground uppercase">
          {title}
        </span>
        {badge}
      </div>
      <span className="text-[9px] font-mono text-muted-foreground tabular-nums shrink-0">
        {count}/{maxCount}
      </span>
    </div>
  );
}

// ─── Macro Context Section ─────────────────────────────────────────────────────

interface MacroContextSectionProps {
  macroData: SymbolData[];
  selectedSymbol: string | null;
  onSelect: (sym: string) => void;
}

function MacroContextSection({
  macroData,
  selectedSymbol,
  onSelect,
}: MacroContextSectionProps) {
  const [collapsed, setCollapsed] = useState(true);

  if (macroData.length === 0) return null;

  return (
    <div
      className="mb-3 rounded-sm border border-border/50 bg-muted/5 overflow-hidden"
      data-ocid="board-macro-context"
    >
      {/* Header with explicit "not ranked" label */}
      <button
        type="button"
        className="w-full flex items-center justify-between px-3 py-1.5 bg-muted/30 border-b border-border/40 cursor-pointer select-none hover:bg-muted/40 transition-colors"
        onClick={() => setCollapsed((c) => !c)}
        aria-expanded={!collapsed}
      >
        <div className="flex items-center gap-2">
          <span className="text-[9px] font-mono font-bold tracking-widest text-muted-foreground uppercase">
            Macro Context
          </span>
          <span className="text-[8px] font-mono text-muted-foreground/40 border border-muted-foreground/20 rounded px-1">
            not ranked with candidates
          </span>
        </div>
        <span className="text-[10px] text-muted-foreground">
          {collapsed ? "▸" : "▾"}
        </span>
      </button>
      {!collapsed && (
        <div className="flex flex-col gap-0.5 p-1.5">
          {macroData.map((d) => (
            <MacroCard
              key={d.symbol}
              data={d}
              isSelected={selectedSymbol === d.symbol}
              onSelect={() => onSelect(d.symbol)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── BoardTab ──────────────────────────────────────────────────────────────────

interface BoardTabProps {
  onNavigateToEntry: () => void;
}

export function BoardTab({ onNavigateToEntry }: BoardTabProps) {
  const symbols = useD64Store(useShallow((s) => s.symbols));
  const selectedSymbol = useD64Store((s) => s.selectedSymbol);
  const setSelectedSymbol = useD64Store((s) => s.setSelectedSymbol);

  // Throttle at 2000ms — board only needs to refresh every 2s
  const throttledSymbols = useThrottledValue(symbols, 2000);

  const pressureCandidates = useMemo(
    () => selectTopPressureCandidates(throttledSymbols, 10),
    [throttledSymbols],
  );

  const actionableCandidates = useMemo(
    () => selectTopActionableCandidates(throttledSymbols, 10),
    [throttledSymbols],
  );

  const continuationBuilds = useMemo(
    () => selectContinuationBuildCandidates(throttledSymbols, 8),
    [throttledSymbols],
  );

  const blowOffWarnings = useMemo(
    () => selectBlowOffWarnings(throttledSymbols),
    [throttledSymbols],
  );

  const macroData = useMemo(
    () => selectMacroContextData(throttledSymbols),
    [throttledSymbols],
  );

  const totalSymbols = Object.keys(throttledSymbols).length;

  const handleSelect = (sym: string) => {
    setSelectedSymbol(sym);
    onNavigateToEntry();
  };

  return (
    <div className="pb-4" data-ocid="board-tab">
      {/* ── MACRO CONTEXT (collapsed by default, not ranked) ── */}
      <div className="px-2 pt-2">
        <MacroContextSection
          macroData={macroData}
          selectedSymbol={selectedSymbol}
          onSelect={handleSelect}
        />
      </div>

      {/* ── RELEASE CANDIDATES label ── */}
      <div className="px-3 pt-1 pb-1.5">
        <span className="text-[8px] font-mono font-bold tracking-widest text-primary/60 uppercase">
          Release Candidates
        </span>
      </div>

      {/* ── PRESSURE CANDIDATES ── */}
      <div className="mb-3">
        <SectionHeader
          title="Pressure Candidates"
          count={pressureCandidates.length}
        />
        {pressureCandidates.length === 0 ? (
          <div
            className="px-4 py-6 text-center"
            data-ocid="board-pressure-empty"
          >
            <p className="text-xs font-mono text-muted-foreground">
              No setups building yet. Monitoring {totalSymbols} symbols.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 p-2">
            {pressureCandidates.map((data) => (
              <PressureCard
                key={data.symbol}
                data={data}
                isSelected={selectedSymbol === data.symbol}
                onSelect={() => handleSelect(data.symbol)}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── ACTIONABLE ── */}
      <div className="mb-3">
        <SectionHeader
          title="Actionable Candidates"
          count={actionableCandidates.length}
        />
        {actionableCandidates.length === 0 ? (
          <div
            className="px-4 py-6 text-center"
            data-ocid="board-actionable-empty"
          >
            <p className="text-xs font-mono text-muted-foreground">
              No active releases. Waiting for ignition.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 p-2">
            {actionableCandidates.map((data) => (
              <ActionableCard
                key={data.symbol}
                data={data}
                isSelected={selectedSymbol === data.symbol}
                onSelect={() => handleSelect(data.symbol)}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── CONTINUATION BUILDS ── */}
      {continuationBuilds.length > 0 && (
        <div className="mb-3">
          <SectionHeader
            title="Continuation Builds"
            count={continuationBuilds.length}
            maxCount={8}
            badge={
              <span className="text-[8px] font-mono text-cyan-400/70 border border-cyan-500/20 rounded px-1">
                2ND LEG?
              </span>
            }
          />
          <div className="flex flex-col gap-1.5 p-2">
            {continuationBuilds.map((data) => (
              <ContinuationCard
                key={data.symbol}
                data={data}
                isSelected={selectedSymbol === data.symbol}
                onSelect={() => handleSelect(data.symbol)}
              />
            ))}
          </div>
        </div>
      )}

      {/* ── BLOW-OFF WARNINGS ── */}
      {blowOffWarnings.length > 0 && (
        <div className="mb-3">
          <SectionHeader
            title="Blow-Off Warnings"
            count={blowOffWarnings.length}
            maxCount={blowOffWarnings.length}
            badge={
              <span className="text-[8px] font-mono text-orange-400/70 border border-orange-500/20 rounded px-1">
                EXIT RISK
              </span>
            }
          />
          <div className="flex flex-col gap-1.5 p-2">
            {blowOffWarnings.map((data) => (
              <BlowOffCard
                key={data.symbol}
                data={data}
                isSelected={selectedSymbol === data.symbol}
                onSelect={() => handleSelect(data.symbol)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
