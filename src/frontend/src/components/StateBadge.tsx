import { SymbolState } from "../types/d64";

interface StateBadgeProps {
  state: SymbolState;
  size?: "sm" | "md";
  className?: string;
}

const STATE_STYLES: Record<SymbolState, string> = {
  [SymbolState.IDLE]: "bg-muted text-muted-foreground",
  [SymbolState.BUILDING]: "bg-muted text-muted-foreground",
  [SymbolState.COMPRESSING]: "bg-secondary text-secondary-foreground",
  [SymbolState.ACCUMULATING]: "bg-secondary text-secondary-foreground",
  [SymbolState.LOADED]: "bg-yellow-900/60 text-yellow-300",
  [SymbolState.ARMED]: "bg-yellow-700/70 text-yellow-200",
  [SymbolState.ENTRY_NOW]: "bg-primary text-primary-foreground",
  [SymbolState.IGNITION]:
    "bg-primary text-primary-foreground shadow-[0_0_12px_rgba(0,255,100,0.4)]",
  [SymbolState.EXPANSION_ACTIVE]: "bg-primary/80 text-primary-foreground",
  [SymbolState.CONTINUATION_BUILD]: "bg-cyan-800/70 text-cyan-200",
  [SymbolState.SECONDARY_IGNITION]:
    "bg-primary text-primary-foreground shadow-[0_0_14px_rgba(0,255,150,0.5)]",
  [SymbolState.BLOW_OFF_RISK]: "bg-orange-800/70 text-orange-200",
  [SymbolState.EXHAUST_RISK]: "bg-orange-700/70 text-orange-100",
  [SymbolState.EXIT_PRESSURE]: "bg-destructive/70 text-destructive-foreground",
  [SymbolState.EXIT_NOW]: "bg-destructive text-destructive-foreground",
  [SymbolState.INVALIDATED]: "bg-destructive/40 text-destructive-foreground/70",
};

export function StateBadge({
  state,
  size = "md",
  className = "",
}: StateBadgeProps) {
  const sizeClass =
    size === "sm" ? "px-2 py-0.5 text-[9px]" : "px-2.5 py-1 text-[10px]";

  return (
    <span
      className={`
        inline-flex items-center rounded font-display font-bold uppercase tracking-widest
        ${sizeClass}
        ${STATE_STYLES[state]}
        ${className}
      `}
    >
      {state.replace(/_/g, " ")}
    </span>
  );
}
