import type { ReactNode } from "react";
import { CaretDown } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Collapse } from "@/components/ui/collapse";

/**
 * Shared chrome for the cards docked above the prompt. Two weights only:
 * passive cards sit almost flat on the page, and a card that is live or
 * waiting for the user lifts onto a brighter surface with a single edge mark.
 * Depth comes from hairlines and light, never from colour.
 */
type PanelCardProps = {
  children: ReactNode;
  className?: string;
  /** Cards nested inside the prompt shell drop the floating shadow. */
  inline?: boolean;
  /** Disable the dock-in animation for cards that update in place. */
  animate?: boolean;
  /** Raised surface plus an edge mark for cards that are live or waiting. */
  accent?: boolean;
};

export function PanelCard({
  children,
  className,
  inline = false,
  animate = true,
  accent = false,
}: PanelCardProps) {
  return (
    <section
      className={cn(
        "relative overflow-hidden",
        inline
          ? "rounded-lg bg-background/40 ring-1 ring-inset ring-border/40"
          : accent
            ? "rounded-xl bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_20px_-14px_rgba(0,0,0,0.4)] ring-1 ring-inset ring-border/60 backdrop-blur-xl dark:shadow-[0_1px_2px_rgba(0,0,0,0.35),0_10px_24px_-16px_rgba(0,0,0,0.65)] dark:ring-white/[0.06]"
            : "rounded-xl bg-card/40 ring-1 ring-inset ring-border/35 dark:bg-card/35 dark:ring-white/[0.04]",
        animate && "animate-dock",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent to-transparent",
          accent ? "via-foreground/20" : "via-foreground/[0.06]",
        )}
      />
      {children}
    </section>
  );
}

export type PanelTone = "default" | "active" | "danger";

const ICON_TONE: Record<PanelTone, string> = {
  default:
    "bg-foreground/[0.045] text-foreground/65 ring-1 ring-inset ring-foreground/[0.05] dark:bg-foreground/[0.07] dark:text-foreground/75 dark:ring-white/[0.06]",
  active:
    "bg-foreground text-background shadow-[0_1px_2px_rgba(0,0,0,0.18)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.45)]",
  danger:
    "bg-destructive/10 text-destructive ring-1 ring-inset ring-destructive/20",
};

export function PanelIcon({
  children,
  tone = "default",
  className,
}: {
  children: ReactNode;
  tone?: PanelTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-md",
        ICON_TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function PanelMeta({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center font-mono text-[calc(9.5px*var(--font-scale))] tabular-nums text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

type PanelHeaderProps = {
  icon?: ReactNode;
  tone?: PanelTone;
  title: string;
  meta?: ReactNode;
  /** Controls shown before the caret (percentages, skip buttons…). */
  trailing?: ReactNode;
  open: boolean;
  onToggle?: () => void;
  label?: string;
  className?: string;
};

export function PanelHeader({
  icon,
  tone = "default",
  title,
  meta,
  trailing,
  open,
  onToggle,
  label,
  className,
}: PanelHeaderProps) {
  const content = (
    <>
      {icon ? <PanelIcon tone={tone}>{icon}</PanelIcon> : null}
      <span className="min-w-0 truncate font-heading text-[calc(12px*var(--font-scale))] font-semibold leading-4 text-foreground">
        {title}
      </span>
      {meta ? <PanelMeta>{meta}</PanelMeta> : null}
    </>
  );

  return (
    <div
      className={cn(
        "group/header flex items-center gap-2 px-2.5 py-1.5",
        onToggle && "transition-colors hover:bg-foreground/[0.02]",
        className,
      )}
    >
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={label ?? title}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2">{content}</div>
      )}

      {trailing ? (
        <div className="flex shrink-0 items-center gap-1.5">{trailing}</div>
      ) : null}

      {onToggle ? (
        <span
          aria-hidden="true"
          className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground/55 transition-colors group-hover/header:text-foreground/80"
        >
          <CaretDown
            weight="bold"
            className={cn(
              "size-2.5 transition-transform",
              open && "rotate-180",
            )}
          />
        </span>
      ) : null}
    </div>
  );
}

export function PanelBody({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Collapse open={open}>
      <div className={cn("border-t border-border/40", className)}>
        {children}
      </div>
    </Collapse>
  );
}
