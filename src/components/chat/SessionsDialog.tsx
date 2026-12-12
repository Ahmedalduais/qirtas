import { useEffect, useMemo, useRef, useState } from "react";
import {
  ClockCounterClockwise,
  DownloadSimple,
  MagnifyingGlass,
  PencilSimple,
  Play,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useFocusTrap } from "@/lib/use-focus-trap";
import {
  deleteSession,
  downloadSessionExport,
  exportSession,
  listSessions,
  renameSession,
  type SessionEntry,
} from "@/lib/sessions";

type SessionsDialogProps = {
  open: boolean;
  onClose: () => void;
  onResume: (entry: SessionEntry) => void | Promise<void>;
  /** Removes the saved copy, closing any tab that is still showing it. */
  onDelete?: (entry: SessionEntry) => Promise<boolean>;
};

function formatDate(entry: SessionEntry): string {
  if (!entry.updatedAt) return "";
  const milliseconds =
    entry.source === "native" ? entry.updatedAt * 1000 : entry.updatedAt;
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    numberingSystem: "latn",
  });
}

function sizeLabel(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Saved conversations. The list comes from the Rust JSONL store in the desktop
 * app and from transcript snapshots in the browser preview; both expose the
 * same actions.
 */
export function SessionsDialog({
  open,
  onClose,
  onResume,
  onDelete,
}: SessionsDialogProps) {
  const { t } = useI18n();
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, panelRef);
  const [entries, setEntries] = useState<SessionEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setLoading(true);
    setQuery("");
    setRenamingId(null);
    setNotice(null);

    listSessions()
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || renamingId) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, renamingId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((entry) =>
      [entry.title, entry.preview, entry.provider, entry.model].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
  }, [entries, query]);

  if (!open) return null;

  const flash = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 2200);
  };

  const startRename = (entry: SessionEntry) => {
    setRenamingId(entry.id);
    setRenameValue(
      entry.title ||
        (entry.titleKey ? t(entry.titleKey) : "") ||
        entry.preview,
    );
  };

  const commitRename = async (entry: SessionEntry) => {
    const value = renameValue.trim();
    setRenamingId(null);
    if (value === entry.title) return;

    try {
      await renameSession(entry, value);
      setEntries((current) =>
        current.map((row) =>
          row.id === entry.id ? { ...row, title: value } : row,
        ),
      );
      flash(t("sessions.renamed"));
    } catch {
      flash(t("sessions.error"));
    }
  };

  const remove = async (entry: SessionEntry) => {
    setBusyId(entry.id);
    try {
      const deleted = onDelete
        ? await onDelete(entry)
        : await deleteSession(entry);
      if (deleted) {
        setEntries((current) => current.filter((row) => row.id !== entry.id));
      }
      flash(t("sessions.deleted"));
    } catch {
      flash(t("sessions.error"));
    } finally {
      setBusyId(null);
    }
  };

  const exportOne = async (entry: SessionEntry) => {
    setBusyId(entry.id);
    try {
      const file = await exportSession(entry);
      await downloadSessionExport(file);
      flash(t("sessions.exported"));
    } catch {
      flash(t("sessions.error"));
    } finally {
      setBusyId(null);
    }
  };

  const resume = async (entry: SessionEntry) => {
    setBusyId(entry.id);
    try {
      await onResume(entry);
      onClose();
    } catch {
      flash(t("sessions.error"));
    } finally {
      setBusyId(null);
    }
  };

  const actionButton =
    "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("sessions.close")}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-background/70 backdrop-blur-[2px]"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("sessions.title")}
        className="animate-rise relative flex max-h-[80vh] w-full max-w-[680px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
      >
        <div className="flex items-start gap-3 border-b border-border/80 px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/50">
            <ClockCounterClockwise weight="duotone" className="size-4.5 text-foreground/80" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[calc(14px*var(--font-scale))] font-semibold tracking-tight">
              {t("sessions.title")}
            </h2>
            <p className="mt-0.5 text-[calc(11.5px*var(--font-scale))] leading-5 text-muted-foreground">
              {t("sessions.desc")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("sessions.close")}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X weight="bold" className="size-3.5" />
          </button>
        </div>

        <div className="shrink-0 px-5 pt-3">
          <div className="relative">
            <MagnifyingGlass className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("sessions.search")}
              dir="auto"
              className="h-8 w-full rounded-md border border-border bg-background ps-8 pe-3 text-[calc(11.5px*var(--font-scale))] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/25"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {loading ? (
            <div className="space-y-2 px-2 py-3">
              {[70, 52, 64, 44].map((width, index) => (
                <div key={index} className="space-y-1.5 rounded-lg border border-border/50 px-3 py-2.5">
                  <div className="skeleton-line h-2.5 rounded-sm" style={{ width: `${width}%` }} />
                  <div className="skeleton-line h-2 rounded-sm" style={{ width: `${Math.max(28, width - 22)}%` }} />
                </div>
              ))}
            </div>
          ) : entries.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <ClockCounterClockwise className="mx-auto size-7 text-muted-foreground/60" />
              <p className="mt-2 text-[calc(12px*var(--font-scale))] font-medium">{t("sessions.empty")}</p>
              <p className="mx-auto mt-1 max-w-[300px] text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                {t("sessions.emptyDesc")}
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <p className="px-3 py-8 text-center text-[calc(11px*var(--font-scale))] text-muted-foreground">
              {t("sessions.noMatches")}
            </p>
          ) : (
            <div className="space-y-1">
              {filtered.map((entry) => {
                const title =
                  entry.title ||
                  (entry.titleKey ? t(entry.titleKey) : "") ||
                  entry.preview ||
                  t("sessions.untitled");
                const date = formatDate(entry);
                const size = sizeLabel(entry.size);
                const busy = busyId === entry.id;

                return (
                  <div
                    key={entry.id}
                    className="group rounded-lg border border-transparent px-2.5 py-2 transition-colors hover:border-border/70 hover:bg-muted/30"
                  >
                    <div className="flex items-start gap-2">
                      <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-border/70 bg-background">
                        <ClockCounterClockwise className="size-3 text-muted-foreground" />
                      </span>

                      <div className="min-w-0 flex-1">
                        {renamingId === entry.id ? (
                          <input
                            value={renameValue}
                            autoFocus
                            onChange={(event) => setRenameValue(event.target.value)}
                            onBlur={() => setRenamingId(null)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void commitRename(entry);
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                setRenamingId(null);
                              }
                            }}
                            placeholder={t("sessions.renameHint")}
                            dir="auto"
                            className="h-7 w-full rounded border border-ring bg-background px-1.5 text-[calc(12px*var(--font-scale))] font-medium text-foreground outline-none ring-1 ring-ring/25"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => void resume(entry)}
                            className="block w-full truncate text-start text-[calc(12px*var(--font-scale))] font-medium text-foreground"
                            title={title}
                          >
                            {title}
                          </button>
                        )}

                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                          {entry.source === "local" ? (
                            <span className="rounded border border-border/70 px-1 py-px">
                              {t("sessions.local")}
                            </span>
                          ) : null}
                          {entry.provider ? <span>{entry.provider}</span> : null}
                          {entry.model ? (
                            <>
                              <span className="text-border">·</span>
                              <span className="truncate">{entry.model}</span>
                            </>
                          ) : null}
                          <span className="text-border">·</span>
                          <span>{t("sessions.messages", { count: entry.messages })}</span>
                          {date ? (
                            <>
                              <span className="text-border">·</span>
                              <span>{date}</span>
                            </>
                          ) : null}
                          {size ? (
                            <>
                              <span className="text-border">·</span>
                              <span>{size}</span>
                            </>
                          ) : null}
                        </div>

                        {entry.preview && entry.preview !== title ? (
                          <p className="mt-0.5 line-clamp-1 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                            {entry.preview}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => void resume(entry)}
                          disabled={busy}
                          title={t("sessions.resume")}
                          aria-label={t("sessions.resume")}
                          className={actionButton}
                        >
                          <Play weight="fill" className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => startRename(entry)}
                          title={t("sessions.rename")}
                          aria-label={t("sessions.rename")}
                          className={actionButton}
                        >
                          <PencilSimple className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void exportOne(entry)}
                          disabled={busy}
                          title={t("sessions.export")}
                          aria-label={t("sessions.export")}
                          className={actionButton}
                        >
                          <DownloadSimple className="size-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void remove(entry)}
                          disabled={busy}
                          title={t("sessions.delete")}
                          aria-label={t("sessions.delete")}
                          className={actionButton}
                        >
                          <Trash className="size-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex h-9 shrink-0 items-center gap-2 border-t border-border/70 px-5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
          <span>{t("sessions.count", { count: entries.length })}</span>
          <span className="ms-auto" aria-live="polite">
            {notice}
          </span>
        </div>
      </div>
    </div>
  );
}
