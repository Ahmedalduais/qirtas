import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const inputClass =
  "h-8 w-full rounded-md border border-border bg-card px-2.5 text-[calc(11.5px*var(--font-scale))] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/30";

export function SettingsHero({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border/60 bg-card/60 text-foreground shadow-xs">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-[calc(14px*var(--font-scale))] font-semibold leading-5 tracking-tight">
            {title}
          </h3>
          <p className="mt-0.5 max-w-prose text-[calc(11px*var(--font-scale))] leading-5 text-muted-foreground">
            {description}
          </p>
        </div>
      </div>
      {children ? (
        <div className="flex shrink-0 items-center gap-1.5">{children}</div>
      ) : null}
    </div>
  );
}

export function SettingsSection({
  icon,
  title,
  description,
  children,
  aside,
  className,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "flex flex-col rounded-xl border border-border/60 bg-card/25 p-4",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-px grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background text-muted-foreground">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[calc(12.5px*var(--font-scale))] font-semibold leading-5">{title}</h3>
          <p className="text-[calc(11px*var(--font-scale))] leading-5 text-muted-foreground">
            {description}
          </p>
        </div>
        {aside ? <div className="shrink-0">{aside}</div> : null}
      </div>
      <div className="mt-3 flex-1">{children}</div>
    </section>
  );
}

export function SettingsOption({
  active,
  onClick,
  children,
  className,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex h-9 items-center justify-center gap-1.5 rounded-md border px-3 text-[calc(11.5px*var(--font-scale))] font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active
          ? "border-foreground/25 bg-foreground text-background"
          : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <span className="mb-1 block text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground">
        {label}
      </span>
      {children}
      {hint ? (
        <span className="mt-1 block text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        checked
          ? "border-foreground/20 bg-foreground"
          : "border-border bg-muted",
      )}
    >
      <span
        className={cn(
          "inline-block size-3.5 rounded-full bg-background shadow-sm transition-transform",
          checked ? "translate-x-[18px] rtl:-translate-x-[18px]" : "translate-x-[3px] rtl:-translate-x-[3px]",
        )}
      />
    </button>
  );
}

export function ToggleRow({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-md border border-border/70 bg-card px-3 py-2">
      <div className="min-w-0">
        <p className="text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">{label}</p>
        {description ? (
          <p className="mt-0.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      <Toggle checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

export function CheckRow({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <div
      role="switch"
      aria-checked={checked}
      aria-label={label}
      tabIndex={0}
      onClick={() => onChange(!checked)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onChange(!checked);
        }
      }}
      className={cn(
        "flex h-7 cursor-pointer select-none items-center gap-2 rounded-md border px-2 text-[calc(11px*var(--font-scale))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        checked
          ? "border-foreground/20 bg-muted/70 text-foreground"
          : "border-border bg-card text-muted-foreground hover:bg-muted/50",
      )}
    >
      <span className="truncate">{label}</span>
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors",
          checked ? "border-foreground/20 bg-foreground" : "border-border bg-muted",
        )}
      >
        <span
          className={cn(
            "inline-block size-3 rounded-full bg-background shadow-sm transition-transform",
            checked
              ? "translate-x-[14px] rtl:-translate-x-[14px]"
              : "translate-x-[2px] rtl:-translate-x-[2px]",
          )}
        />
      </span>
    </div>
  );
}

export function PrimaryButton({
  children,
  onClick,
  disabled,
  className,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}
