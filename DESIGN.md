# Design Brief: D64 Long Release Capture Engine

## Aesthetic
Dark operator-grade trading terminal for intraday long-only release capture. Bloomberg/TradingView inspired. Brutalist-minimal: no decoration, no gradients, pure data-driven interface.

## Differentiation
Multi-coefficient trading engine (EntryCoefficient, HoldCoefficient, ExitCoefficient) with 13-state state machine. Operator-readable: internal logic exposed (orderflow confirms, divergence alerts, trigger failures) via monospace event feeds. Not a generic screener; purpose-built for accumulation-to-release trading.

## Color Palette (Dark OKLCH)
| Token | OKLCH | Usage |
|-------|-------|-------|
| background | 0.12 0 0 | Main surface |
| card | 0.16 0 0 | Elevated content |
| foreground | 0.96 0 0 | Primary text |
| primary | 0.67 0.2 142 | Entry signals, ENTRY_NOW, positive action |
| secondary | 0.24 0 0 | Idle/neutral states, borders |
| accent | 0.68 0.15 215 | HOLD_AGGRESSIVELY, active holds |
| destructive | 0.62 0.25 20 | EXIT_NOW, exhaustion, bearish |
| muted-foreground | 0.52 0 0 | Tertiary text, disabled |
| border | 0.22 0 0 | 1px card borders, dividers |

## Typography
| Layer | Font | Usage |
|-------|------|-------|
| display | Space Grotesk (400/700) | State badges, action labels |
| body | General Sans (400/600) | Labels, descriptions, tab text |
| mono | Geist Mono (400/500) | Numeric scores, event feeds, prices |

## Elevation & Depth
Card borders only: 1px `border-secondary`, no shadows. Raised card: `bg-card`. Content zones: `bg-background`. No blur, no layering effects. High contrast: dark background + bright text.

## Structural Zones
| Zone | Surface | Border | Usage |
|------|---------|--------|-------|
| Header | card | bottom | Symbol selector, timeframe toggle |
| Tab nav | background | none | Segmented button group, mobile-responsive |
| Content cards | card | 1px secondary | Coefficient display, state badge, event feed |
| Action strip | background | top 1px | Prominent entry/exit buttons |
| Sidebar (mobile) | card | right 1px | Symbol list, quick nav |

## Spacing & Rhythm
Grid: 4px base unit. Padding: 8px (xs), 12px (sm), 16px (md), 24px (lg). Gap: 8px (tight), 12px (normal), 16px (loose). Mobile-first: single column stacks, 2-column grid on `md:`, 3-column on `lg:`.

## Component Patterns
**Coefficient display**: Monospace 0-100 number + discrete color band (green 80+, yellow 60-79, red <50). **State badge**: Pill-shaped (24px height), uppercase, font-display. Pre-entry states (IDLE/BUILDING/COMPRESSING/ACCUMULATING/LOADED/ARMED) use `state-idle`; entry/active (ENTRY_NOW/IGNITION/EXPANSION_ACTIVE/PARABOLIC) use `state-entry`; exit/risk (EXHAUST_RISK/EXIT_NOW) use `state-exit`; warnings use `state-warning`. **Event feed**: Monospace, 12px, left-aligned rows with timestamp + signal type + brief reason.

## Motion
Smooth transitions: 0.3s cubic-bezier(0.4, 0, 0.2, 1) on all interactive elements (hover, focus, state changes). No animations on initial load. No bounce or overshoot.

## Constraints
No decorative elements. No full-width gradients. No shadows (borders only). Minimum touch target: 44px. All colors must maintain AA+ contrast in dark mode.

## Signature Detail
Operator-grade transparency: coefficients, state reasons, and reliability metrics always visible. No hidden logic. Event feed explains every decision (orderflow pulse, bearish divergence, trigger confirmed, etc.). This is a workstation for informed trading, not a black-box signal generator.
