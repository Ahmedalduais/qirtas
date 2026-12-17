import { useEffect, useRef, useState, type ReactNode } from "react";
import { CaretDown, Check } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export type SelectOption = {
  id: string;
  label: string;
  description?: string;
  meta?: string;
  badge?: string;
  preview?: string;
  /** Draws a divider above this row; used to split modes from agents. */
  separatorBefore?: boolean;
};

type SelectMenuProps = {
  value: string;
  options: SelectOption[];
  onChange: (id: string) => void;
  label: string;
  align?: "start" | "end";
  className?: string;
  menuClassName?: string;
  children: (open: boolean) => ReactNode;
};

export function SelectMenu({
  value,
  options,
  onChange,
  label,
  align = "start",
  className,
  menuClassName,
  children,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        return;
      }
      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }
      const items = [
        ...(rootRef.current?.querySelectorAll<HTMLButtonElement>(
          "button[role='option']",
        ) ?? []),
      ];
      if (items.length === 0) return;
      event.preventDefault();
      const current = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      let next = 0;
      if (event.key === "ArrowDown") {
        next = current < 0 ? 0 : (current + 1) % items.length;
      } else if (event.key === "ArrowUp") {
        next =
          current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      } else if (event.key === "End") {
        next = items.length - 1;
      }
      items[next]?.focus();
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "group inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-transparent px-1.5 text-xs text-muted-foreground transition-colors outline-none",
          "hover:border-border hover:bg-muted/60 hover:text-foreground",
          "focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/40",
          open && "border-border bg-muted/60 text-foreground",
        )}
      >
        {children(open)}
        <CaretDown
          weight="bold"
          className={cn(
            "size-2.5 shrink-0 opacity-50 transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={label}
          className={cn(
            "absolute bottom-full z-50 mb-1.5 w-72 overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-2xl shadow-black/20 dark:shadow-black/50",
            align === "start" ? "start-0" : "end-0",
            "animate-menu-in",
            menuClassName,
          )}
        >
          <div className="max-h-72 overflow-y-auto overscroll-contain">
            {options.map((option) => {
              const selected = option.id === value;
              return (
                <div key={option.id}>
                  {option.separatorBefore ? (
                    <div
                      role="separator"
                      className="mx-1 my-1 h-px bg-border/60"
                    />
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onChange(option.id);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-md px-2 py-2 text-start transition-colors",
                      "hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
                      selected && "bg-muted/70",
                    )}
                  >
                    {option.preview ? (
                      <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded border border-border bg-background font-mono text-[calc(9px*var(--font-scale))] font-semibold text-foreground">
                        {option.preview}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {option.label}
                        </span>
                        {option.badge ? (
                          <span className="shrink-0 rounded border border-border px-1 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
                            {option.badge}
                          </span>
                        ) : null}
                      </span>
                      {option.description ? (
                        <span className="mt-0.5 block truncate text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                          {option.description}
                        </span>
                      ) : null}
                    </span>
                    {option.meta ? (
                      <span className="mt-0.5 shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                        {option.meta}
                      </span>
                    ) : null}
                    <Check
                      weight="bold"
                      className={cn(
                        "mt-0.5 size-3 shrink-0 text-foreground transition-opacity",
                        selected ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
