import { memo, useCallback, useEffect, useRef, useState } from "react";
import { StateBadge } from "../components/StateBadge";
import { selectRadarEvents } from "../engine/selectors";
import { getStateLabelText } from "../engine/textBands";
import { useThrottledValue } from "../hooks/useThrottledValue";
import { useD64Store } from "../store/d64Store";
import type { RadarEvent } from "../types/d64";

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function fmtCoeff(val: number): string {
  return val > 0 ? Math.round(val).toString() : "--";
}

// ─── Event type config ───────────────────────────────────────────────────────

type EventType = RadarEvent["eventType"];

const EVENT_CONFIG: Record<
  EventType,
  {
    label: string;
    barClass: string;
    bgClass: string;
    textClass: string;
    badgeClass: string;
  }
> = {
  state_transition: {
    label: "STATE",
    barClass: "bg-muted-foreground/60",
    bgClass: "bg-muted/20 hover:bg-muted/40",
    textClass: "text-muted-foreground",
    badgeClass:
      "bg-muted/60 text-muted-foreground border border-muted-foreground/30",
  },
  ignition_confirmed: {
    label: "IGNITION",
    barClass: "bg-green-500",
    bgClass: "bg-green-950/20 hover:bg-green-950/30",
    textClass: "text-green-400",
    badgeClass: "bg-green-950/60 text-green-400 border border-green-500/40",
  },
  flow_confirm: {
    label: "FLOW",
    barClass: "bg-blue-500",
    bgClass: "bg-blue-950/20 hover:bg-blue-950/30",
    textClass: "text-blue-400",
    badgeClass: "bg-blue-950/60 text-blue-400 border border-blue-500/40",
  },
  divergence_detected: {
    label: "DIV",
    barClass: "bg-yellow-500",
    bgClass: "bg-yellow-950/20 hover:bg-yellow-950/30",
    textClass: "text-yellow-400",
    badgeClass: "bg-yellow-950/60 text-yellow-400 border border-yellow-500/40",
  },
  exhaustion_warning: {
    label: "EXHAUST",
    barClass: "bg-orange-500",
    bgClass: "bg-orange-950/20 hover:bg-orange-950/30",
    textClass: "text-orange-400",
    badgeClass: "bg-orange-950/60 text-orange-400 border border-orange-500/40",
  },
  exit_signal: {
    label: "EXIT",
    barClass: "bg-red-500",
    bgClass: "bg-red-950/20 hover:bg-red-950/30",
    textClass: "text-red-400",
    badgeClass: "bg-red-950/60 text-red-400 border border-red-500/40",
  },
  entry_signal: {
    label: "ENTRY",
    barClass: "bg-emerald-500",
    bgClass: "bg-emerald-950/25 hover:bg-emerald-950/40",
    textClass: "text-emerald-400",
    badgeClass:
      "bg-emerald-950/70 text-emerald-400 border border-emerald-500/50",
  },
  continuation_build: {
    label: "CONT",
    barClass: "bg-cyan-500",
    bgClass: "bg-cyan-950/20 hover:bg-cyan-950/30",
    textClass: "text-cyan-400",
    badgeClass: "bg-cyan-950/60 text-cyan-400 border border-cyan-500/40",
  },
  secondary_ignition: {
    label: "2ND LEG",
    barClass: "bg-green-400",
    bgClass: "bg-green-950/25 hover:bg-green-950/40",
    textClass: "text-green-300",
    badgeClass: "bg-green-950/70 text-green-300 border border-green-400/50",
  },
  blow_off_risk: {
    label: "BLOW-OFF",
    barClass: "bg-orange-400",
    bgClass: "bg-orange-950/20 hover:bg-orange-950/30",
    textClass: "text-orange-300",
    badgeClass: "bg-orange-950/60 text-orange-300 border border-orange-400/40",
  },
  runtime_degraded: {
    label: "RUNTIME ↓",
    barClass: "bg-destructive",
    bgClass: "bg-destructive/10 hover:bg-destructive/20",
    textClass: "text-destructive",
    badgeClass:
      "bg-destructive/20 text-destructive border border-destructive/40",
  },
  runtime_restored: {
    label: "RUNTIME ✓",
    barClass: "bg-emerald-600",
    bgClass: "bg-emerald-950/15 hover:bg-emerald-950/25",
    textClass: "text-emerald-400",
    badgeClass:
      "bg-emerald-950/50 text-emerald-400 border border-emerald-600/40",
  },
};

// ─── Filter definitions ──────────────────────────────────────────────────────

const FILTER_CHIPS = [
  { id: "ALL", label: "ALL" },
  { id: "STATE", label: "STATE" },
  { id: "IGNITION", label: "IGNITION" },
  { id: "FLOW", label: "FLOW" },
  { id: "DIV", label: "DIV" },
  { id: "EXHAUST", label: "EXHAUST" },
  { id: "EXIT", label: "EXIT" },
  { id: "ENTRY", label: "ENTRY" },
  { id: "CONTINUATION", label: "CONT" },
  { id: "BLOW_OFF", label: "BLOW-OFF" },
] as const;

type FilterChipId = (typeof FILTER_CHIPS)[number]["id"];

const FILTER_MAP: Record<FilterChipId, EventType[]> = {
  ALL: [],
  STATE: ["state_transition"],
  IGNITION: ["ignition_confirmed"],
  FLOW: ["flow_confirm"],
  DIV: ["divergence_detected"],
  EXHAUST: ["exhaustion_warning"],
  EXIT: ["exit_signal"],
  ENTRY: ["entry_signal"],
  CONTINUATION: ["continuation_build", "secondary_ignition"],
  BLOW_OFF: ["blow_off_risk"],
};

/** Max events rendered in DOM at any time — simple windowing */
const MAX_VISIBLE_EVENTS = 30;

function applyFilters(
  events: RadarEvent[],
  typeFilter: FilterChipId,
  symbolSearch: string,
): RadarEvent[] {
  let result = events;
  if (typeFilter !== "ALL") {
    const allowed = FILTER_MAP[typeFilter];
    result = result.filter((e) => allowed.includes(e.eventType));
  }
  if (symbolSearch.trim()) {
    const q = symbolSearch.trim().toUpperCase();
    result = result.filter((e) => e.symbol.toUpperCase().includes(q));
  }
  return result;
}

// ─── Sub-components ──────────────────────────────────────────────────────────

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-ocid={`radar-filter-${label.toLowerCase()}`}
      className={`px-2.5 py-1 rounded text-[9px] font-mono font-semibold tracking-widest uppercase transition-colors duration-100 whitespace-nowrap ${
        active
          ? "bg-primary text-primary-foreground"
          : "bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted"
      }`}
    >
      {label}
    </button>
  );
}

// ─── Cluster strength badge ───────────────────────────────────────────────────

function ClusterBadge({ clusterStrength }: { clusterStrength: number }) {
  const total = 7;
  const level =
    clusterStrength >= 6
      ? "text-destructive border-destructive/50"
      : clusterStrength >= 4
        ? "text-orange-400 border-orange-500/40"
        : "text-yellow-400 border-yellow-500/40";
  return (
    <span
      className={`px-1.5 py-px rounded-sm text-[8px] font-mono font-bold border ${level}`}
      title={`Exit cluster: ${clusterStrength}/${total} signals active`}
    >
      {clusterStrength}/{total}
    </span>
  );
}

const EventRow = memo(function EventRow({ event }: { event: RadarEvent }) {
  const cfg = EVENT_CONFIG[event.eventType];
  const hasStateChange =
    event.prevState &&
    event.prevState !== event.state &&
    event.eventType === "state_transition";

  // clusterStrength may be injected as an extended field
  const clusterStrength = (event as RadarEvent & { clusterStrength?: number })
    .clusterStrength;
  const showCluster =
    (event.eventType === "exit_signal" ||
      event.eventType === "exhaustion_warning") &&
    clusterStrength !== undefined;

  // State label using canonical textBands
  const stateLabel = getStateLabelText(event.state);

  return (
    <div
      className={`flex gap-0 border-b border-border/40 transition-colors duration-100 ${cfg.bgClass}`}
      data-ocid={`radar-event-${event.id}`}
    >
      {/* Left colored bar */}
      <div className={`w-0.5 shrink-0 ${cfg.barClass}`} />

      {/* Content */}
      <div className="flex-1 min-w-0 px-3 py-2">
        <div className="flex items-center gap-2 mb-0.5 flex-wrap">
          {/* Timestamp */}
          <span className="text-[9px] font-mono text-muted-foreground/50 tabular-nums shrink-0">
            {formatTime(event.timestamp)}
          </span>

          {/* Event type badge */}
          <span
            className={`px-1.5 py-px rounded-sm text-[8px] font-mono font-bold tracking-widest ${cfg.badgeClass}`}
          >
            {cfg.label}
          </span>

          {/* Symbol */}
          <span className="font-mono font-bold text-xs text-foreground tracking-wide">
            {event.symbol.replace("USDT", "")}
          </span>
          <span className="text-[9px] font-mono text-muted-foreground/40">
            USDT
          </span>

          {/* Cluster badge for exit signals */}
          {showCluster && <ClusterBadge clusterStrength={clusterStrength!} />}
        </div>

        {/* State badges row */}
        <div className="flex items-center gap-1 mb-0.5">
          {hasStateChange && event.prevState ? (
            <>
              <StateBadge state={event.prevState} size="sm" />
              <span className="text-[9px] text-muted-foreground/50">→</span>
              <StateBadge state={event.state} size="sm" />
            </>
          ) : (
            <StateBadge state={event.state} size="sm" />
          )}
        </div>

        {/* Canonical state label from textBands */}
        {event.eventType === "state_transition" && (
          <p
            className="text-[9px] font-mono text-muted-foreground/50 mb-0.5 truncate"
            title={stateLabel}
          >
            {stateLabel}
          </p>
        )}

        {/* Description */}
        <p className="text-[10px] font-mono text-muted-foreground leading-relaxed break-words">
          {event.description}
        </p>

        {/* Coefficient snapshot */}
        <div className="flex gap-3 mt-1">
          <span className="text-[9px] font-mono text-muted-foreground/50">
            E:
            <span
              className={`ml-0.5 ${event.coeffSnapshot.entry > 0 ? "text-foreground" : "text-muted-foreground/30"}`}
            >
              {fmtCoeff(event.coeffSnapshot.entry)}
            </span>
          </span>
          <span className="text-[9px] font-mono text-muted-foreground/50">
            H:
            <span
              className={`ml-0.5 ${event.coeffSnapshot.hold > 0 ? "text-foreground" : "text-muted-foreground/30"}`}
            >
              {fmtCoeff(event.coeffSnapshot.hold)}
            </span>
          </span>
          <span className="text-[9px] font-mono text-muted-foreground/50">
            X:
            <span
              className={`ml-0.5 ${event.coeffSnapshot.exit > 0 ? "text-foreground" : "text-muted-foreground/30"}`}
            >
              {fmtCoeff(event.coeffSnapshot.exit)}
            </span>
          </span>
          {event.coeffSnapshot.continuation > 0 && (
            <span className="text-[9px] font-mono text-muted-foreground/50">
              C:
              <span className="ml-0.5 text-foreground">
                {fmtCoeff(event.coeffSnapshot.continuation)}
              </span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

// ─── Main Component ──────────────────────────────────────────────────────────

export function RadarTab() {
  const events = useD64Store((s) => s.radarEvents);
  const [typeFilter, setTypeFilter] = useState<FilterChipId>("ALL");
  const [symbolSearch, setSymbolSearch] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevEventCountRef = useRef(events.length);
  const isAtTopRef = useRef(true);

  // Throttle event list at 1500ms — calmer display cadence
  const throttledEvents = useThrottledValue(events, 1500);

  // Use centralized selector — 30s dedup, cluster gates, 100 max
  const sortedEvents = selectRadarEvents(throttledEvents, 100);

  // Track scroll position — only auto-jump to top when user is already at top
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    isAtTopRef.current = el.scrollTop < 60;
  }, []);

  // When new events arrive, scroll to top only if user was already at top
  useEffect(() => {
    if (events.length > prevEventCountRef.current && isAtTopRef.current) {
      scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }
    prevEventCountRef.current = events.length;
  }, [events.length]);

  const allFiltered = applyFilters(sortedEvents, typeFilter, symbolSearch);

  // Simple windowing: only render the latest MAX_VISIBLE_EVENTS in the DOM
  const visibleEvents = allFiltered.slice(0, MAX_VISIBLE_EVENTS);
  const hiddenCount = allFiltered.length - visibleEvents.length;

  const symbolCount = Object.keys(useD64Store.getState().symbols).length || 50;

  return (
    <div className="flex flex-col h-full" data-ocid="radar-tab">
      {/* Filter bar — sticky */}
      <div className="shrink-0 bg-card/70 border-b border-border backdrop-blur-sm z-10">
        {/* Chips row */}
        <div className="flex gap-1 px-3 pt-2.5 pb-1.5 overflow-x-auto scrollbar-thin">
          {FILTER_CHIPS.map((chip) => (
            <FilterChip
              key={chip.id}
              label={chip.label}
              active={typeFilter === chip.id}
              onClick={() => setTypeFilter(chip.id)}
            />
          ))}
        </div>
        {/* Symbol search + event count */}
        <div className="flex items-center gap-2 px-3 pb-2">
          <input
            type="text"
            value={symbolSearch}
            onChange={(e) => setSymbolSearch(e.target.value)}
            placeholder="Filter symbol…"
            data-ocid="radar-symbol-search"
            className="flex-1 min-w-0 bg-muted/40 border border-border/50 rounded px-2 py-1 text-[10px] font-mono text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:border-primary/60 focus:bg-muted/60 transition-colors"
          />
          <span className="text-[9px] font-mono text-muted-foreground/60 shrink-0 tabular-nums">
            {allFiltered.length}{" "}
            <span className="text-muted-foreground/40">events</span>
            {(typeFilter !== "ALL" || symbolSearch.trim()) && (
              <span className="text-muted-foreground/30"> (filtered)</span>
            )}
          </span>
        </div>
      </div>

      {/* Event list */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto scrollbar-thin"
        data-ocid="radar-event-list"
      >
        {allFiltered.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center py-20 px-6"
            data-ocid="radar-empty-state"
          >
            <div className="text-muted-foreground/25 text-5xl mb-4 pulse-live select-none">
              ◎
            </div>
            <div className="text-muted-foreground text-xs font-mono text-center">
              Monitoring {symbolCount} symbols
            </div>
            <div className="text-muted-foreground/50 text-[10px] font-mono mt-1 text-center">
              Events will appear here as they occur
            </div>
            {(typeFilter !== "ALL" || symbolSearch.trim()) && (
              <button
                type="button"
                onClick={() => {
                  setTypeFilter("ALL");
                  setSymbolSearch("");
                }}
                className="mt-4 px-3 py-1 rounded bg-muted/50 text-muted-foreground text-[9px] font-mono hover:bg-muted transition-colors"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <>
            {visibleEvents.map((event) => (
              <EventRow key={event.id} event={event} />
            ))}
            {hiddenCount > 0 && (
              <div className="px-4 py-2 text-center text-[9px] font-mono text-muted-foreground/40">
                {hiddenCount} older events not shown · use filters to narrow
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
