import { useRef } from "react";
import { StateBadge } from "../components/StateBadge";
import {
  capReliabilityByHealth,
  getContinuationBandText,
  getEntryBandText,
  getExitClusterText,
  getHoldActionText,
  getOrderflowBandText,
  getReliabilityBandText,
} from "../engine/textBands";
import { useThrottledValue } from "../hooks/useThrottledValue";
import { useD64Store } from "../store/d64Store";
import type { SymbolData } from "../types/d64";
import {
  Action,
  PostEntryAction,
  RuntimeHealth,
  SymbolState,
} from "../types/d64";

// ─── ACTIVE state set — full live management semantics ────────────────────────

const ACTIVE_STATES = new Set<SymbolState>([
  SymbolState.IGNITION,
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
  SymbolState.BLOW_OFF_RISK,
  SymbolState.EXHAUST_RISK,
  SymbolState.EXIT_PRESSURE,
  SymbolState.EXIT_NOW,
]);

// States where ContinuationCoefficient is relevant
const CONTINUATION_STATES = new Set<SymbolState>([
  SymbolState.EXPANSION_ACTIVE,
  SymbolState.CONTINUATION_BUILD,
  SymbolState.SECONDARY_IGNITION,
]);

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatPrice(price: number): string {
  if (price >= 1000)
    return price.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  if (price >= 1) return price.toFixed(4);
  return price.toFixed(6);
}

function formatAge(ms: number): string {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function formatTime(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleTimeString("en-US", { hour12: false });
}

function barColor(score: number): string {
  if (score >= 80) return "bg-primary";
  if (score >= 65) return "bg-yellow-400";
  if (score >= 50) return "bg-orange-500";
  return "bg-destructive";
}

function scoreClass(score: number): string {
  if (score >= 80) return "coefficient-high";
  if (score >= 60) return "coefficient-mid";
  return "coefficient-low";
}

/** Standard 4-band classification for change detection */
function coeffBand(score: number): 0 | 1 | 2 | 3 {
  if (score >= 75) return 3;
  if (score >= 60) return 2;
  if (score >= 40) return 1;
  return 0;
}

function exitBandLabel(score: number): string {
  if (score >= 80) return "EXIT_NOW";
  if (score >= 65) return "EXIT_PRESSURE";
  if (score >= 45) return "EXHAUST_RISK";
  return "HOLD";
}

function exitBandClass(score: number): string {
  if (score >= 65) return "text-destructive";
  if (score >= 45) return "text-yellow-400";
  return "text-primary";
}

function groupScoreLabel(score: number): string {
  if (score >= 75) return "HIGH";
  if (score >= 50) return "MED";
  return "LOW";
}

function groupScoreClass(score: number): string {
  if (score >= 75) return "text-primary";
  if (score >= 50) return "text-yellow-400";
  return "text-destructive";
}

function runtimeHealthToLocal(
  rh: RuntimeHealth,
): "HEALTHY" | "MINOR STALENESS" | "DEGRADED" | "UNSAFE FOR ENTRY" {
  switch (rh) {
    case RuntimeHealth.HEALTHY:
      return "HEALTHY";
    case RuntimeHealth.MINOR_STALENESS:
      return "MINOR STALENESS";
    case RuntimeHealth.DEGRADED:
      return "DEGRADED";
    case RuntimeHealth.UNSAFE:
      return "UNSAFE FOR ENTRY";
  }
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[9px] font-mono font-bold tracking-widest text-muted-foreground uppercase mb-2">
      {children}
    </div>
  );
}

function ComponentRow({
  label,
  score,
  isPenalty = false,
}: {
  label: string;
  score: number;
  isPenalty?: boolean;
}) {
  const display = isPenalty ? Math.abs(score) : score;
  const clamped = Math.min(100, Math.max(0, display));
  return (
    <div className="flex items-center gap-2">
      <span className="text-[9px] font-mono text-muted-foreground w-36 min-w-0 truncate">
        {label}
      </span>
      <div className="flex-1 h-1 bg-muted rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${isPenalty ? "bg-destructive" : barColor(clamped)}`}
          style={{ width: `${clamped}%`, transition: "width 0.4s ease-out" }}
        />
      </div>
      <span
        className={`text-[9px] font-mono tabular-nums w-7 text-right ${isPenalty ? "text-destructive" : scoreClass(clamped)}`}
      >
        {isPenalty ? `-${Math.round(display)}` : Math.round(clamped)}
      </span>
    </div>
  );
}

function CoefficientSection({
  title,
  score,
  dimmed,
  centralTruth,
  bandLabelText,
  bandLabelClass,
  hypotheticalTag,
  children,
  stale,
}: {
  title: string;
  score: number;
  dimmed?: boolean;
  centralTruth?: boolean;
  bandLabelText?: string;
  bandLabelClass?: string;
  hypotheticalTag?: boolean;
  children: React.ReactNode;
  stale?: boolean;
}) {
  const clamped = Math.min(100, Math.max(0, score));
  return (
    <div
      className={`bg-card rounded border px-3 py-3 transition-smooth ${
        dimmed
          ? "border-border opacity-40"
          : centralTruth
            ? "border-primary/60 glow-green"
            : "border-border"
      } ${stale ? "opacity-75" : ""}`}
    >
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[9px] font-mono font-bold tracking-widest text-muted-foreground uppercase">
            {title}
          </span>
          {centralTruth && (
            <span className="text-[9px] font-mono font-bold tracking-widest text-primary uppercase px-1.5 py-0.5 rounded bg-primary/15 border border-primary/30 pulse-live">
              ← CENTRAL TRUTH
            </span>
          )}
          {hypotheticalTag && (
            <span className="text-[8px] font-mono text-muted-foreground/50 italic px-1.5 py-0.5 rounded bg-muted/40 border border-border/40">
              (hypothetical)
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {bandLabelText && (
            <span
              className={`text-[9px] font-mono font-bold tracking-wider ${bandLabelClass ?? "text-muted-foreground"}`}
            >
              {bandLabelText}
            </span>
          )}
          <span
            className={`text-2xl font-mono font-bold tabular-nums ${scoreClass(clamped)}`}
          >
            {Math.round(clamped)}
          </span>
        </div>
      </div>
      <div className="h-1.5 bg-muted rounded-full overflow-hidden mb-3">
        <div
          className={`h-full rounded-full ${barColor(clamped)}`}
          style={{ width: `${clamped}%`, transition: "width 0.4s ease-out" }}
        />
      </div>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

// ─── Runtime health banners ───────────────────────────────────────────────────

type HealthLevel =
  | "HEALTHY"
  | "MINOR STALENESS"
  | "DEGRADED"
  | "UNSAFE FOR ENTRY";

function RuntimeHealthBanner({
  health,
  blockReason,
}: { health: HealthLevel; blockReason?: string }) {
  if (health === "HEALTHY") return null;

  if (health === "UNSAFE FOR ENTRY") {
    return (
      <div
        className="rounded border border-red-500/50 bg-red-950/30 px-3 py-2 flex items-start gap-2"
        data-ocid="entry-runtime-unsafe-banner"
      >
        <span className="text-red-400 text-sm shrink-0 mt-0.5">⛔</span>
        <div>
          <div className="text-[10px] font-mono font-bold text-red-400 tracking-wide">
            RUNTIME UNSAFE — ENTRY BLOCKED
          </div>
          <div className="text-[9px] font-mono text-red-400/70 mt-0.5">
            {blockReason ||
              "Engine health is degraded. Entry confidence is unreliable. Check Diagnostics before acting."}
          </div>
        </div>
      </div>
    );
  }

  if (health === "DEGRADED") {
    return (
      <div
        className="rounded border border-orange-500/40 bg-orange-950/20 px-3 py-2 flex items-center gap-2"
        data-ocid="entry-runtime-degraded-banner"
      >
        <span className="text-orange-400 text-xs shrink-0">⚠</span>
        <div className="text-[9px] font-mono text-orange-400/80">
          <span className="font-bold">Degraded runtime</span> — reliability
          score capped at 59. Use reduced sizing.
        </div>
      </div>
    );
  }

  // MINOR STALENESS
  return (
    <div
      className="rounded border border-amber-500/30 bg-amber-950/10 px-3 py-1.5 flex items-center gap-2"
      data-ocid="entry-runtime-stale-banner"
    >
      <span className="text-amber-400 text-xs shrink-0">◌</span>
      <div className="text-[9px] font-mono text-amber-400/70">
        Minor staleness detected — reliability capped at 79.
      </div>
    </div>
  );
}

// ─── Exit panel: pre-entry label ──────────────────────────────────────────────

function ExitPanelHeader({ isActive }: { isActive: boolean }) {
  if (isActive) return null;
  return (
    <div
      className="mb-2 px-3 py-1.5 rounded bg-muted/20 border border-border/40 flex items-center gap-2"
      title="No active position — this is a hypothetical post-entry risk view"
    >
      <span className="text-[9px] font-mono text-muted-foreground/50 italic tracking-widest uppercase">
        POST-ENTRY EXIT MODEL
      </span>
      <span className="text-[8px] font-mono text-muted-foreground/40 border border-border/30 rounded px-1">
        hypothetical
      </span>
    </div>
  );
}

// ─── LOADED discipline blocker note ───────────────────────────────────────────

function BlockerNote({
  blockerReason,
  title,
}: { blockerReason: string | null | undefined; title?: string }) {
  if (!blockerReason) return null;
  return (
    <div
      className="flex items-start gap-2 px-3 py-2 rounded border border-amber-500/30 bg-amber-950/10"
      data-ocid="entry-blocker-note"
    >
      <span className="text-amber-400 text-xs shrink-0 mt-0.5">◈</span>
      <div>
        <div className="text-[9px] font-mono font-bold text-amber-400 tracking-wide mb-0.5">
          {title ?? "LOADED CONDITION NOT MET"}
        </div>
        <div className="text-[9px] font-mono text-amber-400/80">
          {blockerReason}
        </div>
      </div>
    </div>
  );
}

// ─── Quick-select when no symbol ─────────────────────────────────────────────

function EmptyState() {
  const symbols = useD64Store((s) => s.symbols);
  const setSelected = useD64Store((s) => s.setSelectedSymbol);

  const top5 = Object.values(symbols)
    .filter(
      (s) =>
        s.state === SymbolState.ARMED ||
        s.state === SymbolState.ENTRY_NOW ||
        s.state === SymbolState.IGNITION,
    )
    .sort((a, b) => b.entryCoeff - a.entryCoeff)
    .slice(0, 5);

  return (
    <div
      className="flex flex-col items-center py-10 px-4"
      data-ocid="entry-empty-state"
    >
      <div className="text-3xl mb-3 opacity-30">⬡</div>
      <p className="text-muted-foreground text-xs font-mono mb-1">
        Select a symbol from the Board to see entry details.
      </p>
      <p className="text-muted-foreground/50 text-[10px] font-mono mb-5">
        Or pick a top candidate below
      </p>
      {top5.length > 0 && (
        <div className="w-full max-w-sm space-y-2">
          {top5.map((s) => (
            <button
              key={s.symbol}
              type="button"
              onClick={() => setSelected(s.symbol)}
              data-ocid={`entry-quick-select-${s.symbol}`}
              className="w-full flex items-center justify-between bg-card border border-border hover:border-primary/50 rounded px-3 py-2 transition-smooth"
            >
              <span className="font-mono font-bold text-xs text-foreground">
                {s.symbol.replace("USDT", "/USDT")}
              </span>
              <div className="flex items-center gap-2">
                <StateBadge state={s.state} size="sm" />
                <span
                  className={`font-mono text-xs font-bold tabular-nums ${scoreClass(s.entryCoeff)}`}
                >
                  E:{Math.round(s.entryCoeff)}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Symbol selector ──────────────────────────────────────────────────────────

function SymbolSelector() {
  const symbols = useD64Store((s) => s.symbols);
  const selected = useD64Store((s) => s.selectedSymbol);
  const setSelected = useD64Store((s) => s.setSelectedSymbol);

  const options = Object.values(symbols)
    .sort((a, b) => b.entryCoeff - a.entryCoeff)
    .slice(0, 30);

  return (
    <select
      value={selected ?? ""}
      onChange={(e) => setSelected(e.target.value || null)}
      data-ocid="entry-symbol-select"
      className="bg-card border border-border text-foreground font-mono text-sm px-3 py-2 rounded w-full appearance-none"
    >
      <option value="">Select symbol…</option>
      {options.map((s) => (
        <option key={s.symbol} value={s.symbol}>
          {s.symbol.replace("USDT", "/USDT")} · E:{Math.round(s.entryCoeff)} ·{" "}
          {s.state}
        </option>
      ))}
    </select>
  );
}

// ─── Phase Banner (state-driven, not postEntryAction-driven) ──────────────────

function PhaseBanner({ d, isActive }: { d: SymbolData; isActive: boolean }) {
  // Derive hold action label using textBands for consistency
  const holdActionText = isActive
    ? getHoldActionText(d.holdCoeff, d.blowOffRisk)
    : null;

  return (
    <div
      className={`rounded border px-3 py-2 flex items-center justify-between ${
        isActive
          ? "bg-primary/10 border-primary/30"
          : "bg-muted/20 border-border"
      }`}
      data-ocid="entry-phase-banner"
    >
      <div>
        <div
          className={`text-[9px] font-mono font-bold tracking-widest uppercase ${isActive ? "text-primary" : "text-muted-foreground"}`}
        >
          {isActive ? "POST-ENTRY PHASE" : "PRE-ENTRY PHASE"}
        </div>
        <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
          {isActive
            ? (holdActionText ??
              "HoldCoefficient is central truth — track expansion health")
            : "EntryCoefficient drives readiness — await trigger"}
        </div>
      </div>
      <div
        className={`text-[9px] font-mono font-bold tracking-widest uppercase px-2 py-1 rounded ${isActive ? "bg-primary/20 text-primary" : "bg-muted text-muted-foreground"}`}
      >
        {isActive ? "IN TRADE" : "SCOUTING"}
      </div>
    </div>
  );
}

// ─── Why Now section ──────────────────────────────────────────────────────────

function WhyNow({ d, health }: { d: SymbolData; health: RuntimeHealth }) {
  const ec = d.entryComponents;
  const hc = d.holdComponents;

  const groupA = {
    score: Math.round(
      (ec.context15m + ec.moveWorthTrading + ec.invalidationClarity) / 3,
    ),
  };
  const groupB = {
    score: Math.round(
      (ec.accumulation5m + ec.compression5m + ec.trigger1m) / 3,
    ),
  };
  const groupC = {
    score: Math.round((ec.orderflowConfirm + ec.bullishDivergence) / 2),
  };
  const groupD = { score: Math.round((ec.reliability + hc.reliability) / 2) };

  // Band-stable — only update groupC text when orderflow band crosses
  const groupCBandRef = useRef<number>(-1);
  const stableGroupCBand = useRef(0);
  const orderflowScore = ec.orderflowConfirm;

  // Derive orderflow band (0-4) using same thresholds as getOrderflowBandText
  const flowBand =
    orderflowScore >= 80
      ? 4
      : orderflowScore >= 65
        ? 3
        : orderflowScore >= 50
          ? 2
          : orderflowScore >= 30
            ? 1
            : 0;

  if (flowBand !== groupCBandRef.current) {
    groupCBandRef.current = flowBand;
    stableGroupCBand.current = flowBand;
  }

  function groupSummary(group: "A" | "B" | "C" | "D"): string {
    if (group === "A") {
      if (groupA.score >= 75)
        return "15m trend is bullish and expansion room appears adequate. Move-worth-trading threshold cleared.";
      if (groupA.score >= 50)
        return "15m context is partially aligned. Move may be limited or overhead resistance present.";
      return "15m context is weak or against trend. No valid long context.";
    }
    if (group === "B") {
      if (groupB.score >= 75)
        return "5m accumulation and compression are mature. 1m trigger is firing or ready to fire.";
      if (groupB.score >= 50)
        return "Accumulation building but compression or trigger is not yet confirmed.";
      return "No meaningful accumulation or compression detected on 5m.";
    }
    if (group === "C") {
      // Use getOrderflowBandText from textBands.ts — score-consistent
      const divNote = d.divergenceState.includes("BULLISH")
        ? "Bullish divergence adds conviction."
        : "No adverse divergence present.";
      const flowText = getOrderflowBandText(ec.orderflowConfirm);
      return `${flowText} ${divNote}`;
    }
    // D
    const cappedRel = capReliabilityByHealth(groupD.score, health);
    return getReliabilityBandText(cappedRel, health);
  }

  const groups: {
    id: "A" | "B" | "C" | "D";
    label: string;
    subtitle: string;
    borderColor: string;
    score: number;
  }[] = [
    {
      id: "A",
      label: "A · CONTEXT",
      subtitle: "15m trend, expansion room, move quality",
      borderColor: "border-accent/50",
      score: groupA.score,
    },
    {
      id: "B",
      label: "B · ACTIVATION",
      subtitle: "Accumulation, compression, trigger",
      borderColor: "border-yellow-500/40",
      score: groupB.score,
    },
    {
      id: "C",
      label: "C · EXECUTION",
      subtitle: "Orderflow, divergence, entry readiness",
      borderColor: "border-primary/40",
      score: groupC.score,
    },
    {
      id: "D",
      label: "D · RELIABILITY",
      subtitle: "Data trust, signal consistency",
      borderColor: "border-muted-foreground/30",
      score: groupD.score,
    },
  ];

  return (
    <div
      className="bg-card rounded border border-border px-3 py-3"
      data-ocid="entry-why-now"
    >
      <SectionTitle>Why Now — D64 Group Analysis</SectionTitle>
      <div className="space-y-2">
        {groups.map((g) => (
          <div key={g.id} className={`border-l-2 ${g.borderColor} pl-3 py-1`}>
            <div className="flex items-center justify-between mb-0.5">
              <span className="text-[9px] font-mono font-bold tracking-widest text-foreground uppercase">
                {g.label}
              </span>
              <span
                className={`text-[9px] font-mono font-bold tracking-widest ${groupScoreClass(g.score)}`}
              >
                {groupScoreLabel(g.score)} · {g.score}
              </span>
            </div>
            <div className="text-[9px] font-mono text-muted-foreground/60 mb-1">
              {g.subtitle}
            </div>
            <div className="text-[10px] font-mono text-foreground/80 leading-relaxed">
              {groupSummary(g.id)}
            </div>
          </div>
        ))}
      </div>
      {d.stateReason && (
        <div className="mt-2 pt-2 border-t border-border">
          <div className="text-[9px] font-mono text-muted-foreground uppercase tracking-widest mb-0.5">
            Engine Reason
          </div>
          <div className="text-[10px] font-mono text-foreground/90 leading-relaxed">
            {d.stateReason}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── What Invalidates section ─────────────────────────────────────────────────

function WhatInvalidates({
  d,
  isActive,
}: { d: SymbolData; isActive: boolean }) {
  const price = d.position?.entryPrice ?? d.price;
  const hardSL = d.trailingSL ?? (isActive ? null : price * 0.985);

  function trailingNote(): string {
    switch (d.state) {
      case SymbolState.IGNITION:
        return "Trail below 1m reclaim base — preserve ignition gains";
      case SymbolState.EXPANSION_ACTIVE:
        return "Trail below 5m continuation structure";
      case SymbolState.BLOW_OFF_RISK:
        return "Very tight — trail immediately on wick rejection";
      case SymbolState.EXHAUST_RISK:
        return "Tighten to within 1-2% of current price";
      default:
        return `Hard stop below invalidation zone — approx ${hardSL ? formatPrice(hardSL) : "N/A"}`;
    }
  }

  return (
    <div
      className="bg-card rounded border border-border px-3 py-3"
      data-ocid="entry-invalidates"
    >
      <SectionTitle>What Invalidates</SectionTitle>
      <div className="space-y-2">
        <div className="text-[10px] font-mono text-foreground/90 leading-relaxed">
          {isActive
            ? "Primary invalidation: price breaks below the continuation structure or hold coefficient collapses below 50 with rising exit signals."
            : "Primary invalidation: price breaks below the accumulation base or setup structure. Coefficient deterioration is supportive, not the sole trigger."}
        </div>
        <div className="flex items-center justify-between pt-1">
          <span className="text-[9px] font-mono text-muted-foreground uppercase tracking-widest">
            {isActive ? "Trailing SL" : "Hard SL"}
          </span>
          <span className="text-[10px] font-mono font-bold tabular-nums text-destructive">
            {d.trailingSL
              ? formatPrice(d.trailingSL)
              : hardSL
                ? formatPrice(hardSL)
                : isActive
                  ? "N/A"
                  : "N/A pre-entry"}
          </span>
        </div>
        <div className="bg-muted/20 rounded px-2 py-1.5 border border-border">
          <div className="text-[9px] font-mono text-muted-foreground uppercase tracking-widest mb-0.5">
            Trailing Doctrine
          </div>
          <div className="text-[10px] font-mono text-foreground/80">
            {trailingNote()}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Exhaustion Risk section ──────────────────────────────────────────────────

function ExhaustionRisk({ d, isActive }: { d: SymbolData; isActive: boolean }) {
  const xc = d.exitComponents;
  const rows: { label: string; score: number; desc: string }[] = [
    {
      label: "Bearish Divergence",
      score: xc.bearishDivergenceRisk,
      desc: "Price making higher highs while momentum makes lower highs",
    },
    {
      label: "Flow Weakening",
      score: xc.flowWeakeningRisk,
      desc: "Buy-side orderflow thinning on continuation",
    },
    {
      label: "Failure to Continue",
      score: xc.failureToContinueRisk,
      desc: "Price not expanding despite favorable structure",
    },
    {
      label: "Trigger Failure 1m",
      score: xc.triggerFailureRisk1m,
      desc: "1m impulse candles failing to follow through",
    },
    {
      label: "Structure Damage 5m",
      score: xc.structureDamage5m,
      desc: "5m continuation structure breaking down",
    },
    {
      label: "Blow-Off Risk",
      score: xc.blowOffRisk,
      desc: "Parabolic extension — sharp reversal risk",
    },
    {
      label: "Reliability Risk",
      score: xc.reliabilityRisk,
      desc: "Data quality degraded — signal trust reduced",
    },
  ];

  const elevated = rows.filter((r) => r.score > 40);
  const clusterCount = xc.clusterStrength ?? elevated.length;
  const clusterSignals = xc.clusterSignals ?? [];

  const clusterClass =
    clusterCount >= 3
      ? "text-destructive"
      : clusterCount >= 2
        ? "text-yellow-400"
        : "text-muted-foreground";
  const clusterLabel =
    clusterCount >= 3
      ? "🔴 CRITICAL CLUSTER"
      : clusterCount >= 2
        ? "🟡 CLUSTER WARNING"
        : "🟢 NO CLUSTER";

  // Use textBands for recommendation wording
  function recommendation(): { text: string; cls: string } {
    if (!isActive) {
      if (clusterCount >= 3)
        return { text: "IF ENTERED: EXIT PRESSURE", cls: "text-destructive" };
      if (clusterCount >= 2)
        return { text: "IF ENTERED: TIGHTEN SL", cls: "text-yellow-400" };
      return { text: "IF ENTERED: HOLD BIAS", cls: "text-primary" };
    }
    if (clusterCount >= 3)
      return { text: "PREPARE EXIT", cls: "text-destructive" };
    if (clusterCount >= 2)
      return { text: "TIGHTEN SL", cls: "text-yellow-400" };
    return { text: "HOLD", cls: "text-primary" };
  }
  const rec = recommendation();

  // Exit cluster text from textBands
  const clusterText = getExitClusterText(clusterCount, clusterSignals);

  return (
    <div
      className="bg-card rounded border border-orange-700/30 px-3 py-3"
      data-ocid="entry-exhaustion-risk"
    >
      <div className="flex items-center justify-between mb-2">
        <SectionTitle>Exhaustion Risk</SectionTitle>
        <span
          className={`text-[9px] font-mono font-bold tracking-widest ${rec.cls}`}
        >
          → {rec.text}
        </span>
      </div>

      <div className="flex items-center justify-between mb-2 bg-muted/20 rounded px-2 py-1">
        <span
          className={`text-[9px] font-mono font-bold tracking-widest ${clusterClass}`}
        >
          {clusterLabel}
        </span>
        <span
          className={`text-[9px] font-mono tabular-nums ${clusterClass}`}
          data-ocid="entry-cluster-count"
        >
          Cluster: {clusterCount}/7 signals
        </span>
      </div>

      {clusterCount > 0 && (
        <div className="mb-2 text-[9px] font-mono text-muted-foreground/70 leading-relaxed px-1">
          {clusterText}
        </div>
      )}

      {elevated.length === 0 ? (
        <div className="text-[9px] font-mono text-muted-foreground">
          No elevated exit signals — move is clean.
        </div>
      ) : (
        <div className="space-y-2">
          {elevated.map((r) => (
            <div
              key={r.label}
              className="border-l-2 border-destructive/40 pl-2"
            >
              <div className="flex items-center justify-between">
                <span className="text-[9px] font-mono font-bold text-foreground">
                  {r.label}
                </span>
                <span className="text-[9px] font-mono tabular-nums text-destructive">
                  {Math.round(r.score)}
                </span>
              </div>
              <div className="text-[9px] font-mono text-muted-foreground/70 leading-tight">
                {r.desc}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 pt-2 border-t border-border text-[9px] font-mono text-muted-foreground/50">
        Exit requires 2+ signals to converge — not a single spike.
      </div>
    </div>
  );
}

// ─── Late Entry Warning — ATR-based extension model ──────────────────────────

function LateEntryWarning({ d }: { d: SymbolData }) {
  // Use notTooLateScore from releaseRank.inputs if available (0–100)
  // notTooLateScore = 100 at ≤2 ATRs extension, 0 at ≥4 ATRs extension
  const notTooLateScore = d.releaseRank?.inputs?.notTooLateScore ?? 100;

  // Derive severity tiers:
  //   ≥70 = clean (≤2.5 ATRs)
  //   40–69 = caution (2.5–3.5 ATRs)
  //   <40  = late/blocked (>3.5 ATRs)
  const isBlocked = notTooLateScore < 40;
  const isWarning = notTooLateScore < 70 && !isBlocked;

  // Derive approximate ATR distance label from score (inverse of linear formula)
  // notTooLateScore = 100 - max(0, (movesFromBase - 2) * 25)
  // so movesFromBase = 2 + (100 - score) / 25
  const approxATRDist = (2 + (100 - notTooLateScore) / 25).toFixed(1);

  // Also check blowOffRisk compounding late-entry block
  const blowOffBlock =
    (d.releaseRank?.inputs?.notTooLateScore ?? 100) < 60 && d.blowOffRisk > 60;

  if (!isBlocked && !isWarning && !blowOffBlock) {
    return (
      <div
        className="rounded border px-3 py-2 flex items-start gap-2 bg-primary/5 border-primary/20"
        data-ocid="entry-late-warning"
      >
        <span className="text-sm mt-0.5">✓</span>
        <div>
          <div className="text-[10px] font-mono font-bold text-primary">
            Entry timing appears clean
          </div>
          <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
            Extension from base ≤ 2 ATRs. Entry from base is acceptable.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`rounded border px-3 py-2 flex items-start gap-2 ${
        isBlocked || blowOffBlock
          ? "bg-red-950/20 border-red-500/40"
          : "bg-yellow-900/20 border-yellow-600/30"
      }`}
      data-ocid="entry-late-warning"
    >
      <span
        className={`text-sm mt-0.5 ${isBlocked || blowOffBlock ? "text-red-400" : "text-yellow-400"}`}
      >
        ⚠
      </span>
      <div>
        <div
          className={`text-[10px] font-mono font-bold ${isBlocked || blowOffBlock ? "text-red-400" : "text-yellow-400"}`}
        >
          {isBlocked
            ? `LATE ENTRY BLOCKED — ~${approxATRDist} ATR extension`
            : blowOffBlock
              ? "LATE ENTRY + BLOW-OFF RISK — entry blocked"
              : `LATE ENTRY CAUTION — ~${approxATRDist} ATR extension`}
        </div>
        <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
          {isBlocked
            ? "Extension from base exceeds 3.5 ATRs. Late chase — reward-to-risk has deteriorated significantly."
            : blowOffBlock
              ? "Blow-off risk is elevated while price is already extended. Entry avoided."
              : "Extension from base is 2–3.5 ATRs. Verify reward-to-risk before entry. Consider waiting for a pullback."}
        </div>
        {notTooLateScore < 100 && (
          <div className="text-[9px] font-mono text-muted-foreground/60 mt-1">
            NotTooLate score: {Math.round(notTooLateScore)}/100
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Entry Map ────────────────────────────────────────────────────────────────

function EntryMap({ d }: { d: SymbolData }) {
  const ref = d.position?.entryPrice ?? d.price;
  const tp1 = ref * 1.02;
  const tp2 = ref * 1.05;
  const hardSL = ref * 0.985;
  const rows = [
    { label: "Entry Ref", val: formatPrice(ref), cls: "text-foreground" },
    {
      label: "TP1 (+2%)",
      val: formatPrice(tp1),
      cls: "text-primary/70",
      note: "milestone only",
    },
    {
      label: "TP2 (+5%)",
      val: formatPrice(tp2),
      cls: "text-primary/50",
      note: "milestone only",
    },
    {
      label: "Hard SL (−1.5%)",
      val: formatPrice(hardSL),
      cls: "text-destructive",
    },
  ];
  if (d.trailingSL)
    rows.push({
      label: "Trailing SL",
      val: formatPrice(d.trailingSL),
      cls: "text-destructive",
    });

  return (
    <div
      className="bg-card rounded border border-primary/25 px-3 py-3"
      data-ocid="entry-map"
    >
      <SectionTitle>Entry Map</SectionTitle>
      <div className="space-y-1.5">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between">
            <span className="text-[9px] font-mono text-muted-foreground">
              {r.label}
            </span>
            <div className="flex items-center gap-2">
              {"note" in r && r.note && (
                <span className="text-[8px] font-mono text-muted-foreground/50">
                  {r.note}
                </span>
              )}
              <span
                className={`text-[10px] font-mono font-bold tabular-nums ${r.cls}`}
              >
                {r.val}
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 pt-2 border-t border-border text-[9px] font-mono text-muted-foreground/50">
        TP1/TP2 are milestones only. True exit is exhaustion cluster.
      </div>
    </div>
  );
}

// ─── Main EntryTab ────────────────────────────────────────────────────────────

export function EntryTab() {
  const selected = useD64Store((s) => s.selectedSymbol);
  const d = useD64Store((s) => (selected ? s.symbols[selected] : null));
  const entryBlocked = useD64Store((s) => s.entryBlocked);
  const entryBlockReason = useD64Store((s) => s.entryBlockReason);

  // Derive runtime health from symbol's runtimeHealth field (consistent with engine truth)
  const symbolHealth: RuntimeHealth = d?.runtimeHealth ?? RuntimeHealth.HEALTHY;
  const health: HealthLevel = runtimeHealthToLocal(symbolHealth);

  // ── Throttle coefficient scores at 800ms for visual stability ──────────────
  const rawEntryCoeff = d?.entryCoeff ?? 0;
  const rawHoldCoeff = d?.holdCoeff ?? 0;
  const rawExitCoeff = d?.exitCoeff ?? 0;
  const rawContinuationCoeff = d?.continuationCoeff ?? 0;
  const throttledEntryCoeff = useThrottledValue(rawEntryCoeff, 800);
  const throttledHoldCoeff = useThrottledValue(rawHoldCoeff, 800);
  const throttledExitCoeff = useThrottledValue(rawExitCoeff, 800);
  const throttledContinuationCoeff = useThrottledValue(
    rawContinuationCoeff,
    800,
  );

  // ── Band-gate state display — only update when state actually changes ───────
  const lastRenderedState = useRef<SymbolState | null>(null);
  const stableState = useRef<SymbolState | null>(null);
  if (d && d.state !== lastRenderedState.current) {
    lastRenderedState.current = d.state;
    stableState.current = d.state;
  }

  // ── Band-gate coefficient bands ────────────────────────────────────────────
  const lastEntryBand = useRef<number>(-1);
  const lastHoldBand = useRef<number>(-1);
  const lastExitBand = useRef<number>(-1);

  const currentEntryBand = coeffBand(throttledEntryCoeff);
  const currentHoldBand = coeffBand(throttledHoldCoeff);
  const currentExitBand = coeffBand(throttledExitCoeff);

  const stableEntryBand = useRef(currentEntryBand);
  const stableHoldBand = useRef(currentHoldBand);
  const stableExitBand = useRef(currentExitBand);

  if (currentEntryBand !== lastEntryBand.current) {
    lastEntryBand.current = currentEntryBand;
    stableEntryBand.current = currentEntryBand;
  }
  if (currentHoldBand !== lastHoldBand.current) {
    lastHoldBand.current = currentHoldBand;
    stableHoldBand.current = currentHoldBand;
  }
  if (currentExitBand !== lastExitBand.current) {
    lastExitBand.current = currentExitBand;
    stableExitBand.current = currentExitBand;
  }

  // ── Apply reliability cap based on RuntimeHealth ───────────────────────────
  const cappedEntryReliability = d
    ? capReliabilityByHealth(d.entryComponents.reliability, symbolHealth)
    : 0;
  const cappedHoldReliability = d
    ? capReliabilityByHealth(d.holdComponents.reliability, symbolHealth)
    : 0;

  // ── Determine if we are in ACTIVE (post-entry) state ──────────────────────
  const isActive = d ? ACTIVE_STATES.has(d.state) : false;
  const showContinuation = d ? CONTINUATION_STATES.has(d.state) : false;

  const showExhaustionRisk = d
    ? isActive ||
      d.state === SymbolState.ENTRY_NOW ||
      d.state === SymbolState.ARMED
    : false;
  const showLateEntry = d
    ? d.state === SymbolState.ENTRY_NOW ||
      d.state === SymbolState.IGNITION ||
      d.state === SymbolState.ARMED
    : false;
  const showEntryMap = d
    ? [
        SymbolState.LOADED,
        SymbolState.ARMED,
        SymbolState.ENTRY_NOW,
        SymbolState.IGNITION,
      ].includes(d.state)
    : false;

  // Action badge — respects pre/post-entry context
  const rawAction = d
    ? String(d.postEntryAction ?? d.action).replace(/_/g, " ")
    : "";
  const actionBadgeContent = (() => {
    if (!d) return "";
    // Pre-entry: never show HOLD or HOLD_AGGRESSIVELY as live wording
    if (!isActive && d.postEntryAction === PostEntryAction.HOLD)
      return "If entered: Hold bias";
    if (!isActive && d.postEntryAction === PostEntryAction.HOLD_AGGRESSIVELY)
      return "If entered: Hold bias";
    if (!isActive && d.postEntryAction === PostEntryAction.MONITOR_EXHAUSTION)
      return "If entered: Monitor exhaustion";
    if (!isActive && d.postEntryAction === PostEntryAction.MONITOR_CONTINUATION)
      return "If entered: Monitor continuation";
    return rawAction;
  })();

  const actionBadgeClass = d
    ? d.postEntryAction === PostEntryAction.HOLD_AGGRESSIVELY ||
      d.action === Action.ENTRY_NOW
      ? "bg-primary/20 text-primary"
      : d.postEntryAction === PostEntryAction.EXIT_NOW ||
          d.postEntryAction === PostEntryAction.EXIT_PRESSURE
        ? "bg-destructive/20 text-destructive"
        : "bg-muted text-muted-foreground"
    : "bg-muted text-muted-foreground";

  // Entry band text from textBands.ts
  const entryBandText = getEntryBandText(throttledEntryCoeff);

  return (
    <div className="pb-6" data-ocid="entry-tab">
      {/* Symbol selector header */}
      <div className="px-4 py-3 border-b border-border">
        <SymbolSelector />
      </div>

      {!d ? (
        <EmptyState />
      ) : (
        <div className="px-4 space-y-3 pt-3">
          {/* ── Entry Blocked Banner (store-driven) ────────────── */}
          {entryBlocked && (
            <div
              className="rounded border border-red-500/50 bg-red-950/30 px-3 py-2 flex items-start gap-2"
              data-ocid="entry-blocked-banner"
            >
              <span className="text-red-400 text-sm shrink-0 mt-0.5">⛔</span>
              <div>
                <div className="text-[10px] font-mono font-bold text-red-400 tracking-wide">
                  ENTRY BLOCKED — RUNTIME UNSAFE
                </div>
                <div className="text-[9px] font-mono text-red-400/70 mt-0.5">
                  {entryBlockReason ||
                    "Runtime health unsafe. Check Diagnostics."}
                </div>
              </div>
            </div>
          )}

          {/* ── Runtime Health Banner (symbol-level) ─────────── */}
          {!entryBlocked && (
            <RuntimeHealthBanner
              health={health}
              blockReason={entryBlockReason}
            />
          )}

          {/* ── Header ──────────────────────────────────────── */}
          <div
            className="flex items-start justify-between gap-3"
            data-ocid="entry-header"
          >
            <div className="min-w-0">
              <div className="flex items-baseline gap-1 flex-wrap">
                <span className="font-mono font-bold text-xl text-foreground tracking-tight leading-none">
                  {d.symbol.replace("USDT", "")}
                </span>
                <span className="font-mono text-sm text-muted-foreground">
                  /USDT
                </span>
                {d.isStale && (
                  <span className="text-[8px] font-mono text-yellow-500/80 border border-yellow-600/30 rounded px-1 ml-1">
                    ⊘ cached
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 mt-1">
                <span
                  className={`font-mono text-base font-bold tabular-nums ${d.isStale ? "opacity-75" : ""} text-foreground`}
                >
                  {formatPrice(d.price)}
                </span>
                <span
                  className={`font-mono text-xs tabular-nums ${d.change24h >= 0 ? "text-primary" : "text-destructive"}`}
                >
                  {d.change24h >= 0 ? "+" : ""}
                  {d.change24h.toFixed(2)}%
                </span>
              </div>
              <div className="flex items-center gap-2 mt-1">
                <span className="text-[9px] font-mono text-muted-foreground">
                  In state {formatAge(d.stateChangedAt)}
                </span>
                <span className="text-[9px] font-mono text-muted-foreground/50">
                  ·
                </span>
                <span className="text-[9px] font-mono text-muted-foreground">
                  Updated {formatTime(d.lastUpdated)}
                </span>
                {d.isStale && (
                  <span className="text-[9px] font-mono text-yellow-400 font-bold">
                    STALE
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1.5 shrink-0">
              <div className="flex items-center gap-1.5">
                <StateBadge state={stableState.current ?? d.state} />
                {/* REVERSAL-LOADED badge */}
                {d.reversalLoaded && (
                  <span
                    className="text-[8px] font-mono font-bold tracking-widest uppercase px-1.5 py-0.5 rounded bg-accent/20 text-accent border border-accent/30"
                    data-ocid="entry-reversal-loaded-badge"
                  >
                    REVERSAL-LOADED
                  </span>
                )}
              </div>
              <span
                className={`text-[10px] font-mono font-bold tracking-widest uppercase px-2 py-0.5 rounded ${actionBadgeClass}`}
                data-ocid="entry-action-badge"
              >
                {d.isStale
                  ? `${actionBadgeContent} (cached)`
                  : actionBadgeContent}
              </span>
            </div>
          </div>

          {/* ── Phase Banner ─────────────────────────────────── */}
          <PhaseBanner d={d} isActive={isActive} />

          {/* ── LOADED Blocker Reason ─────────────────────────── */}
          {!isActive && d.blockerReason && (
            <BlockerNote blockerReason={d.blockerReason} />
          )}

          {/* ── Late entry block banner (pre-entry + ENTRY_NOW but extension > 3 ATRs) ── */}
          {!isActive &&
            (d.state === SymbolState.ENTRY_NOW ||
              d.state === SymbolState.ARMED ||
              d.state === SymbolState.IGNITION) &&
            (d.releaseRank?.inputs?.notTooLateScore ?? 100) < 40 && (
              <BlockerNote
                title="LATE ENTRY BLOCKED — EXTENSION TOO LARGE"
                blockerReason={`Extension from base ≈ ${(2 + (100 - (d.releaseRank?.inputs?.notTooLateScore ?? 100)) / 25).toFixed(1)} ATRs. Even with high EntryCoefficient, reward-to-risk has deteriorated. Wait for pullback or pass this setup.`}
              />
            )}

          {/* ── Entry Coefficient ──────────────────────────────── */}
          <CoefficientSection
            title="Entry Coefficient"
            score={throttledEntryCoeff}
            dimmed={isActive || health === "UNSAFE FOR ENTRY"}
            bandLabelText={entryBandText}
            stale={d.isStale}
          >
            <ComponentRow
              label="Context 15m"
              score={d.entryComponents.context15m}
            />
            <ComponentRow
              label="Accumulation 5m"
              score={d.entryComponents.accumulation5m}
            />
            <ComponentRow
              label="Compression 5m"
              score={d.entryComponents.compression5m}
            />
            <ComponentRow
              label="Trigger 1m"
              score={d.entryComponents.trigger1m}
            />
            <ComponentRow
              label="Orderflow Confirm"
              score={d.entryComponents.orderflowConfirm}
            />
            <ComponentRow
              label="Bullish Divergence"
              score={d.entryComponents.bullishDivergence}
            />
            <ComponentRow
              label="Move Worth Trading"
              score={d.entryComponents.moveWorthTrading}
            />
            <ComponentRow
              label="Invalidation Clarity"
              score={d.entryComponents.invalidationClarity}
            />
            {/* Capped reliability — uses capReliabilityByHealth from textBands.ts */}
            <ComponentRow label="Reliability" score={cappedEntryReliability} />
            {/* Orderflow band text — must match numeric score */}
            <div className="pt-1 text-[9px] font-mono text-muted-foreground/60 leading-relaxed">
              Orderflow:{" "}
              {getOrderflowBandText(d.entryComponents.orderflowConfirm)}
            </div>
            {d.entryComponents.blockerPenalty > 0 && (
              <ComponentRow
                label="Blocker Penalty"
                score={d.entryComponents.blockerPenalty}
                isPenalty
              />
            )}
          </CoefficientSection>

          {/* ── Hold Coefficient ───────────────────────────────── */}
          <CoefficientSection
            title="Hold Coefficient"
            score={throttledHoldCoeff}
            centralTruth={isActive}
            dimmed={!isActive}
            hypotheticalTag={!isActive}
            stale={d.isStale}
          >
            <ComponentRow
              label="Expansion Health"
              score={d.holdComponents.expansionHealth}
            />
            <ComponentRow
              label="Orderflow Persistence"
              score={d.holdComponents.orderflowPersistence}
            />
            <ComponentRow
              label="Structure Integrity 5m"
              score={d.holdComponents.structureIntegrity5m}
            />
            <ComponentRow
              label="Pullback Quality"
              score={d.holdComponents.pullbackQuality}
            />
            <ComponentRow
              label="Volume Continuation"
              score={d.holdComponents.volumeContinuation}
            />
            <ComponentRow
              label="Recovery 1m"
              score={d.holdComponents.recovery1m}
            />
            <ComponentRow
              label="Trend Persistence 15m"
              score={d.holdComponents.trendPersistence15m}
            />
            {/* Capped reliability */}
            <ComponentRow label="Reliability" score={cappedHoldReliability} />
            {d.holdComponents.exhaustionPenalty > 0 && (
              <ComponentRow
                label="Exhaustion Penalty"
                score={d.holdComponents.exhaustionPenalty}
                isPenalty
              />
            )}
            {d.holdComponents.bearishDivergencePenalty > 0 && (
              <ComponentRow
                label="Bearish Div Penalty"
                score={d.holdComponents.bearishDivergencePenalty}
                isPenalty
              />
            )}
          </CoefficientSection>

          {/* ── Continuation Coefficient — only in active expansion states ──── */}
          {showContinuation && (
            <CoefficientSection
              title="Continuation Coefficient"
              score={throttledContinuationCoeff}
              bandLabelText={getContinuationBandText(
                throttledContinuationCoeff,
              )}
              stale={d.isStale}
            >
              <ComponentRow
                label="Structure Hold Quality"
                score={d.continuationComponents.structureHoldQuality}
              />
              <ComponentRow
                label="Breakout Acceptance"
                score={d.continuationComponents.breakoutAcceptanceQuality}
              />
              <ComponentRow
                label="Pullback Health"
                score={d.continuationComponents.pullbackHealth}
              />
              <ComponentRow
                label="Orderflow Persistence"
                score={d.continuationComponents.orderflowPersistence}
              />
              <ComponentRow
                label="Volume Continuation"
                score={d.continuationComponents.volumeContinuation}
              />
              <ComponentRow
                label="Recovery Strength"
                score={d.continuationComponents.recoveryStrength}
              />
              <ComponentRow
                label="5m Higher Low Integrity"
                score={d.continuationComponents.higherLowIntegrity5m}
              />
              <ComponentRow
                label="Reliability"
                score={d.continuationComponents.reliability}
              />
              {d.continuationComponents.bearishDivergencePenalty > 0 && (
                <ComponentRow
                  label="Bearish Div Penalty"
                  score={d.continuationComponents.bearishDivergencePenalty}
                  isPenalty
                />
              )}
              <div className="pt-1 text-[9px] font-mono text-muted-foreground/60 leading-relaxed">
                {getContinuationBandText(throttledContinuationCoeff)}
              </div>
            </CoefficientSection>
          )}

          {/* ── Exit Coefficient ─────────────────────────────── */}
          <div>
            <ExitPanelHeader isActive={isActive} />
            <CoefficientSection
              title="Exit Coefficient"
              score={throttledExitCoeff}
              bandLabelText={
                isActive ? exitBandLabel(throttledExitCoeff) : undefined
              }
              bandLabelClass={exitBandClass(throttledExitCoeff)}
              stale={d.isStale}
            >
              <ComponentRow
                label="Bearish Divergence Risk"
                score={d.exitComponents.bearishDivergenceRisk}
              />
              <ComponentRow
                label="Flow Weakening Risk"
                score={d.exitComponents.flowWeakeningRisk}
              />
              <ComponentRow
                label="Failure to Continue"
                score={d.exitComponents.failureToContinueRisk}
              />
              <ComponentRow
                label="Trigger Failure 1m"
                score={d.exitComponents.triggerFailureRisk1m}
              />
              <ComponentRow
                label="Structure Damage 5m"
                score={d.exitComponents.structureDamage5m}
              />
              <ComponentRow
                label="Blow-Off Risk"
                score={d.exitComponents.blowOffRisk}
              />
              <ComponentRow
                label="Reliability Risk"
                score={d.exitComponents.reliabilityRisk}
              />
              {/* Cluster indicator from ExitComponents.clusterStrength */}
              {(d.exitComponents.clusterStrength ?? 0) > 0 && (
                <div
                  className={`mt-1 pt-1 border-t border-border text-[9px] font-mono font-bold ${
                    (d.exitComponents.clusterStrength ?? 0) >= 3
                      ? "text-destructive"
                      : (d.exitComponents.clusterStrength ?? 0) >= 2
                        ? "text-yellow-400"
                        : "text-muted-foreground"
                  }`}
                  data-ocid="entry-exit-cluster-indicator"
                >
                  Cluster: {d.exitComponents.clusterStrength}/7 signals active
                </div>
              )}
              <div className="pt-1 text-[9px] font-mono text-muted-foreground/50">
                {isActive
                  ? "Exit requires 2+ signals to converge — not a single spike."
                  : "Hypothetical — reflects what exit risk would be if position were entered now."}
              </div>
            </CoefficientSection>
          </div>

          {/* ── Why Now ─────────────────────────────────────────── */}
          <WhyNow d={d} health={symbolHealth} />

          {/* ── What Invalidates ──────────────────────────────── */}
          <WhatInvalidates d={d} isActive={isActive} />

          {/* ── Exhaustion Risk ───────────────────────────────── */}
          {showExhaustionRisk && <ExhaustionRisk d={d} isActive={isActive} />}

          {/* ── Late Entry Warning ───────────────────────────── */}
          {showLateEntry && <LateEntryWarning d={d} />}

          {/* ── Entry Map ────────────────────────────────────── */}
          {showEntryMap && <EntryMap d={d} />}

          {/* ── Active Position ──────────────────────────────── */}
          {d.position && (
            <div
              className="bg-card rounded border border-accent/30 px-3 py-3"
              data-ocid="entry-position"
            >
              <SectionTitle>Active Position</SectionTitle>
              <div className="space-y-1.5">
                {[
                  {
                    label: "Entry Price",
                    val: formatPrice(d.position.entryPrice),
                    cls: "text-foreground",
                  },
                  {
                    label: "Entry State",
                    val: d.position.entryState,
                    cls: "text-muted-foreground",
                  },
                  {
                    label: "P/L",
                    val: `${d.position.currentPL >= 0 ? "+" : ""}${(d.position.currentPL * 100).toFixed(2)}%`,
                    cls:
                      d.position.currentPL >= 0
                        ? "text-primary"
                        : "text-destructive",
                  },
                  {
                    label: "TP1",
                    val: formatPrice(d.position.tp1),
                    cls: "text-primary/60",
                  },
                  {
                    label: "TP2",
                    val: formatPrice(d.position.tp2),
                    cls: "text-primary/40",
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="flex justify-between items-center"
                  >
                    <span className="text-[9px] font-mono text-muted-foreground">
                      {row.label}
                    </span>
                    <span
                      className={`text-[10px] font-mono font-bold tabular-nums ${row.cls}`}
                    >
                      {row.val}
                    </span>
                  </div>
                ))}
                {d.trailingSL && (
                  <div className="flex justify-between items-center pt-1 border-t border-border">
                    <span className="text-[9px] font-mono text-muted-foreground">
                      Trailing SL
                    </span>
                    <span className="text-[10px] font-mono font-bold tabular-nums text-destructive">
                      {formatPrice(d.trailingSL)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
