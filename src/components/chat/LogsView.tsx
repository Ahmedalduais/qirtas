import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Eraser,
  MagnifyingGlass,
  Scroll,
  WarningCircle,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { clearLog, useAppLog, type LogLevel } from "@/lib/app-log";
import { cn } from "@/lib/utils";

type Filter = "all" | LogLevel;

const LEVELS: Filter[] = ["all", "info", "warn", "error"];

function levelTone(level: LogLevel) {
  if (level === "error") return "text-rose-600 dark:text-rose-400";
  if (level === "warn") return "text-amber-700 dark:text-amber-400";
  return "text-muted-foreground";
}

/**
 * Run log for the current window: agent events, filesystem failures and
 * session operations. It is intentionally in-memory — nothing here is worth
 * persisting across restarts, and keeping it out of `localStorage` avoids
 * leaking project paths into a backup.
 */
export function LogsView() {
  const { t } = useI18n();
  const entries = useAppLog();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter !== "all" && entry.level !== filter) return false;
      if (!needle) return true;
      return (
        entry.message.toLowerCase().includes(needle) ||
        entry.source.toLowerCase().includes(needle)
      );
    });
  }, [entries, filter, query]);

  const counts = useMemo(() => {
    const next = { info: 0, warn: 0, error: 0 };
    for (const entry of entries) next[entry.level] += 1;
    return next;
  }, [entries]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/70 bg-card/40 px-3">
        <Scroll weight="regular" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-[calc(11.5px*var(--font-scale))] font-medium">{t("logs.title")}</span>
        <span className="rounded border border-border/70 px-1 py-px font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
          {t("logs.count", { count: entries.length })}
        </span>

        <div className="ms-auto flex items-center gap-1">
          {LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              onClick={() => setFilter(level)}
              aria-pressed={filter === level}
              className={cn(
                "h-6 rounded-md px-1.5 text-[calc(10px*var(--font-scale))] font-medium transition-colors",
                filter === level
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {level === "all"
                ? t("logs.filter.all")
                : t(`logs.filter.${level}` as const)}
              {level !== "all" ? (
                <span className="ms-1 font-mono text-[calc(8.5px*var(--font-scale))] opacity-70">
                  {counts[level]}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        <div className="relative hidden sm:block">
          <MagnifyingGlass className="pointer-events-none absolute inset-y-0 start-2 my-auto size-3 text-muted-foreground" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("logs.search")}
            aria-label={t("logs.search")}
            className="h-6 w-40 rounded-md border border-border bg-background ps-7 pe-2 text-[calc(10.5px*var(--font-scale))] outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/30"
          />
        </div>

        <button
          type="button"
          onClick={() => {
            clearLog();
            setQuery("");
            setFilter("all");
          }}
          title={t("logs.clear")}
          aria-label={t("logs.clear")}
          className="grid size-6 shrink-0 place-items-center rounded-md border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Eraser className="size-3" />
        </button>
        <button
          type="button"
          onClick={() => {
            const list = listRef.current;
            if (list) list.scrollTop = list.scrollHeight;
          }}
          title={t("logs.latest")}
          aria-label={t("logs.latest")}
          className="grid size-6 shrink-0 place-items-center rounded-md border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowDown className="size-3" />
        </button>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-auto" dir="ltr">
        {rows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <Scroll className="size-5 text-muted-foreground/50" />
            <p className="text-[calc(11.5px*var(--font-scale))] text-muted-foreground">
              {entries.length === 0 ? t("logs.empty") : t("logs.noMatch")}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse font-mono text-[calc(10.5px*var(--font-scale))]">
            <tbody>
              {rows.map((entry) => (
                <tr
                  key={entry.id}
                  className="border-b border-border/30 align-top last:border-0 hover:bg-muted/30"
                >
                  <td className="w-[68px] shrink-0 whitespace-nowrap px-3 py-[3px] text-muted-foreground/60">
                    {new Date(entry.at).toLocaleTimeString("en-GB", {
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </td>
                  <td
                    className={cn(
                      "w-[70px] shrink-0 whitespace-nowrap px-2 py-[3px]",
                      levelTone(entry.level),
                    )}
                  >
                    {entry.level}
                  </td>
                  <td className="w-[90px] shrink-0 whitespace-nowrap px-2 py-[3px] text-foreground/70">
                    {entry.source}
                  </td>
                  <td className="px-2 py-[3px] text-foreground/85">
                    <span className="break-all">{entry.message}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="flex h-6 shrink-0 items-center gap-2 border-t border-border/70 px-3 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
        {counts.error > 0 ? (
          <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400">
            <WarningCircle weight="fill" className="size-2.5" />
            {t("logs.errors", { count: counts.error })}
          </span>
        ) : (
          <span>{t("logs.footer")}</span>
        )}
        <span className="ms-auto">{t("logs.shown", { count: rows.length })}</span>
      </div>
    </div>
  );
}
