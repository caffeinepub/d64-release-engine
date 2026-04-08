import type { ReactNode } from "react";
import { useD64Store } from "../store/d64Store";

interface LayoutProps {
  children: ReactNode;
  activeTab: string;
  onTabChange: (tab: string) => void;
}

const TABS = [
  { id: "board", label: "Board", icon: BoardIcon },
  { id: "radar", label: "Radar", icon: RadarIcon },
  { id: "entry", label: "Entry", icon: EntryIcon },
  { id: "diagnostics", label: "Diag", icon: DiagIcon },
];

function BoardIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
    </svg>
  );
}
function RadarIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="2" />
      <line x1="12" y1="2" x2="12" y2="6" />
      <line x1="12" y1="18" x2="12" y2="22" />
    </svg>
  );
}
function EntryIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M12 2L2 7l10 5 10-5-10-5z" />
      <path d="M2 17l10 5 10-5" />
      <path d="M2 12l10 5 10-5" />
    </svg>
  );
}
function DiagIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
    </svg>
  );
}

function StatusDot() {
  const isPolling = useD64Store((s) => s.isPolling);
  const error = useD64Store((s) => s.pollingError);
  const lastPoll = useD64Store((s) => s.diagnostics.lastPollAt);

  const now = Date.now();
  const isStale = lastPoll > 0 && now - lastPoll > 10_000;

  let label = "SIM";
  let color = "bg-accent";
  if (error) {
    label = "ERR";
    color = "bg-destructive";
  } else if (!isPolling) {
    label = "OFF";
    color = "bg-muted-foreground";
  } else if (isStale) {
    label = "STALE";
    color = "bg-yellow-500";
  }

  return (
    <div className="flex items-center gap-1.5">
      <span className={`w-2 h-2 rounded-full ${color} animate-pulse`} />
      <span className="text-[10px] font-mono text-muted-foreground tracking-widest">
        {label}
      </span>
    </div>
  );
}

export function Layout({ children, activeTab, onTabChange }: LayoutProps) {
  return (
    <div className="flex flex-col h-screen w-full max-w-lg mx-auto bg-background overflow-hidden">
      {/* Header */}
      <header className="flex items-center justify-between px-4 py-3 bg-card border-b border-border shrink-0">
        <div className="flex flex-col">
          <span className="text-sm font-display font-bold tracking-widest text-foreground uppercase">
            D64 ENGINE
          </span>
          <span className="text-[10px] font-mono text-muted-foreground tracking-wider">
            LONG · RELEASE · CAPTURE
          </span>
        </div>
        <StatusDot />
      </header>

      {/* Tab bar */}
      <nav
        className="flex bg-card border-b border-border shrink-0"
        data-ocid="tab-nav"
      >
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              data-ocid={`tab-${tab.id}`}
              aria-label={tab.label}
              className={`flex-1 flex flex-col items-center gap-0.5 py-2.5 text-[10px] font-display font-semibold tracking-widest uppercase transition-colors duration-150 ${
                active
                  ? "text-primary border-b-2 border-primary"
                  : "text-muted-foreground hover:text-foreground border-b-2 border-transparent"
              }`}
            >
              <tab.icon />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Content */}
      <main
        className="flex-1 overflow-y-auto bg-background"
        data-ocid="main-content"
      >
        {children}
      </main>

      {/* Footer */}
      <footer className="px-4 py-2 bg-card border-t border-border shrink-0">
        <p className="text-[9px] font-mono text-muted-foreground text-center">
          © {new Date().getFullYear()}. Built with love using{" "}
          <a
            href={`https://caffeine.ai?utm_source=caffeine-footer&utm_medium=referral&utm_content=${encodeURIComponent(typeof window !== "undefined" ? window.location.hostname : "")}`}
            className="text-primary hover:underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            caffeine.ai
          </a>
        </p>
      </footer>
    </div>
  );
}
