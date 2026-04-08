interface CoefficientBarProps {
  label: string;
  score: number;
  showComponents?: boolean;
  components?: Record<string, number>;
  className?: string;
}

function getBarColor(score: number): string {
  if (score >= 80) return "bg-primary";
  if (score >= 65) return "bg-yellow-400";
  if (score >= 50) return "bg-orange-500";
  return "bg-destructive";
}

function getScoreClass(score: number): string {
  if (score >= 80) return "coefficient-high";
  if (score >= 50) return "coefficient-mid";
  return "coefficient-low";
}

export function CoefficientBar({
  label,
  score,
  showComponents,
  components,
  className = "",
}: CoefficientBarProps) {
  const clamped = Math.min(100, Math.max(0, score));
  const barColor = getBarColor(clamped);
  const scoreClass = getScoreClass(clamped);

  return (
    <div
      className={`bg-card rounded border border-border p-3 ${className}`}
      data-ocid="coeff-bar"
    >
      <div className="flex items-baseline gap-2 mb-2">
        <span className="text-xs font-mono text-muted-foreground tracking-wider">
          {label}
        </span>
        <span
          className={`text-3xl font-display font-bold tabular-nums ${scoreClass}`}
        >
          {Math.round(clamped)}
        </span>
      </div>

      {/* Bar — CSS transition: width 0.4s ease-out for smooth visual glide */}
      <div className="h-1.5 bg-muted rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full ${barColor}`}
          style={{
            width: `${clamped}%`,
            transition: "width 0.4s ease-out",
          }}
        />
      </div>

      {/* Components */}
      {showComponents && components && (
        <div className="mt-2 space-y-1">
          {Object.entries(components).map(([key, val]) => (
            <div key={key} className="flex items-center gap-2">
              <span className="text-[9px] font-mono text-muted-foreground w-32 truncate tracking-wide">
                {key.replace(/([A-Z])/g, " $1").toLowerCase()}
              </span>
              <div className="flex-1 h-1 bg-muted rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${getBarColor(val)}`}
                  style={{
                    width: `${Math.min(100, Math.max(0, val))}%`,
                    transition: "width 0.4s ease-out",
                  }}
                />
              </div>
              <span className="text-[9px] font-mono text-muted-foreground w-6 text-right tabular-nums">
                {Math.round(val)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
