import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowElbowDownLeft, MagnifyingGlass } from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { cn } from "@/lib/utils";

export type PaletteAction = {
  id: string;
  label: string;
  /** Optional secondary line, e.g. the shortcut that also runs it. */
  hint?: string;
  icon?: ReactNode;
  run: () => void;
};

type CommandPaletteProps = {
  open: boolean;
  actions: PaletteAction[];
  onClose: () => void;
};

/**
 * Ctrl+K palette. It only executes actions the shell passes in, so every entry
 * stays wired to the same code path as its toolbar button.
 */
export function CommandPalette({ open, actions, onClose }: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const needle = query.trim().toLowerCase();
  const results = needle
    ? actions.filter((action) =>
        `${action.label} ${action.hint ?? ""}`.toLowerCase().includes(needle),
      )
    : actions;

  useEffect(() => {
    if (active >= results.length) setActive(0);
  }, [results.length, active]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${active}"]`,
    );
    node?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  if (!open) return null;

  const run = (index: number) => {
    const action = results[index];
    if (!action) return;
    onClose();
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-start justify-center bg-black/30 px-3 pt-[12vh] backdrop-blur-[2px]"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("command.title")}
        className="w-full max-w-[560px] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl shadow-black/25"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setActive((current) =>
              results.length === 0 ? 0 : (current + 1) % results.length,
            );
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((current) =>
              results.length === 0
                ? 0
                : (current - 1 + results.length) % results.length,
            );
          } else if (event.key === "Enter") {
            event.preventDefault();
            run(active);
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-3">
          <MagnifyingGlass className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            placeholder={t("command.placeholder")}
            aria-label={t("command.placeholder")}
            spellCheck={false}
            autoComplete="off"
            className="h-10 min-w-0 flex-1 bg-transparent text-[calc(12.5px*var(--font-scale))] outline-none placeholder:text-muted-foreground/70"
          />
          <kbd className="shrink-0 rounded border border-border/80 bg-muted px-1 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
            Esc
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[330px] overflow-y-auto p-1">
          {results.length === 0 ? (
            <p className="px-2.5 py-6 text-center text-[calc(11.5px*var(--font-scale))] text-muted-foreground">
              {t("command.empty")}
            </p>
          ) : (
            results.map((action, index) => (
              <button
                key={action.id}
                type="button"
                data-index={index}
                onPointerMove={() => setActive(index)}
                onClick={() => run(index)}
                aria-current={index === active}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start transition-colors",
                  index === active
                    ? "bg-foreground text-background"
                    : "text-foreground hover:bg-muted",
                )}
              >
                <span
                  className={cn(
                    "grid size-5 shrink-0 place-items-center rounded",
                    index === active
                      ? "bg-background/20 text-background"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {action.icon}
                </span>
                <span className="min-w-0 flex-1 truncate text-[calc(11.5px*var(--font-scale))] font-medium">
                  {action.label}
                </span>
                {action.hint ? (
                  <span
                    className={cn(
                      "shrink-0 font-mono text-[calc(9px*var(--font-scale))]",
                      index === active
                        ? "text-background/70"
                        : "text-muted-foreground/70",
                    )}
                  >
                    {action.hint}
                  </span>
                ) : index === active ? (
                  <ArrowElbowDownLeft className="size-3 shrink-0 text-background/70" />
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
