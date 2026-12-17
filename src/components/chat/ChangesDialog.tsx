import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsCounterClockwise,
  CaretRight,
  FilePlus,
  FileText,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { DialogShell } from "@/components/ui/dialog-shell";
import { diffLines, diffStats } from "@/lib/text-diff";
import { cn } from "@/lib/utils";
import {
  listCheckpoints,
  readCheckpoint,
  restoreCheckpoint,
  type CheckpointDiff,
  type CheckpointTurn,
} from "@/lib/checkpoints";

type ChangesDialogProps = {
  open: boolean;
  sessionId: string;
  onClose: () => void;
  /** Called after a successful restore so the editor can reload the file. */
  onRestored?: (paths: string[]) => void;
};

function formatTime(value: number): string {
  const date = new Date(value);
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
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Review of everything the agent wrote in this session, newest turn first.
 * Each row is one prompt; restoring it puts every touched file back the way it
 * was before that prompt ran.
 */
export function ChangesDialog({
  open,
  sessionId,
  onClose,
  onRestored,
}: ChangesDialogProps) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const [turns, setTurns] = useState<CheckpointTurn[]>([]);
  const [loading, setLoading] = useState(false);
  const [openTurn, setOpenTurn] = useState<string | null>(null);
  const [diff, setDiff] = useState<{ key: string; value: CheckpointDiff } | null>(null);
  const [diffLoading, setDiffLoading] = useState<string | null>(null);
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [confirmTurn, setConfirmTurn] = useState<string | null>(null);
  const [busyTurn, setBusyTurn] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setNotice(null);
    setConfirmTurn(null);
    setDiff(null);
    setOpenTurn(null);

    listCheckpoints(sessionId)
      .then((rows) => {
        if (cancelled) return;
        setTurns(rows);
        setOpenTurn(rows[0]?.turnId ?? null);
      })
      .catch(() => {
        if (!cancelled) setTurns([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, sessionId]);

  const restore = async (turn: CheckpointTurn) => {
    if (confirmTurn !== turn.turnId) {
      setConfirmTurn(turn.turnId);
      setNotice(null);
      return;
    }

    setBusyTurn(turn.turnId);
    try {
      const report = await restoreCheckpoint(sessionId, turn.turnId);
      setTurns((current) => current.filter((row) => row.turnId !== turn.turnId));
      setNotice(
        report.skipped.length > 0
          ? t("changes.restoredPartial", {
              count: report.restored,
              skipped: report.skipped.length,
            })
          : t("changes.restored", { count: report.restored }),
      );
      onRestored?.(turn.files.map((file) => file.path));
    } catch {
      setNotice(t("changes.restoreFailed"));
    } finally {
      setBusyTurn(null);
      setConfirmTurn(null);
    }
  };

  const showDiff = async (turn: CheckpointTurn, path: string) => {
    const key = `${turn.turnId}:${path}`;
    if (diff?.key === key) {
      setDiff(null);
      return;
    }
    setDiffExpanded(false);
    setDiffLoading(key);
    try {
      const value = await readCheckpoint(sessionId, turn.turnId, path);
      setDiff({ key, value });
    } catch {
      setDiff(null);
    } finally {
      setDiffLoading(null);
    }
  };

  const rows = useMemo(
    () =>
      diff
        ? diffLines(diff.value.oldContent, diff.value.newContent).slice(0, 600)
        : [],
    [diff],
  );
  const stats = useMemo(() => diffStats(rows), [rows]);
  const visibleRows = diffExpanded ? rows : rows.slice(0, 12);
  const hiddenRows = rows.length - visibleRows.length;

  if (!open) return null;

  return (
    <DialogShell open={open} onClose={onClose} closeLabel={t("changes.close")}>

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("changes.title")}
        className="animate-rise relative flex max-h-[82vh] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[0_24px_80px_-24px_rgba(0,0,0,0.45)] ring-1 ring-inset ring-white/[0.04] dark:ring-white/[0.03]"
      >
        <div className="flex items-start gap-3.5 border-b border-border/50 px-6 py-5">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-foreground/[0.045] ring-1 ring-inset ring-foreground/[0.05] dark:bg-foreground/[0.07] dark:ring-white/[0.06]">
            <ArrowsCounterClockwise weight="duotone" className="size-4.5 text-foreground/70" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-heading text-[calc(15px*var(--font-scale))] font-semibold">
              {t("changes.title")}
            </h2>
            <p className="mt-1 text-[calc(11.5px*var(--font-scale))] leading-5 text-muted-foreground/75">
              {t("changes.desc")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("changes.close")}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <X weight="bold" className="size-3.5" />
          </button>
        </div>

        {notice ? (
          <p className="border-b border-border/50 bg-foreground/[0.03] px-6 py-2 font-mono text-[calc(10px*var(--font-scale))] text-foreground/75">
            {notice}
          </p>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {loading ? (
            <p className="px-2 py-6 text-center text-[calc(11.5px*var(--font-scale))] text-muted-foreground">
              {t("changes.loading")}
            </p>
          ) : turns.length === 0 ? (
            <div className="px-2 py-10 text-center">
              <FileText className="mx-auto size-6 text-muted-foreground/50" />
              <p className="mt-2 text-[calc(12px*var(--font-scale))] text-muted-foreground">
                {t("changes.empty")}
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {turns.map((turn) => {
                const expanded = openTurn === turn.turnId;
                const confirming = confirmTurn === turn.turnId;
                const busy = busyTurn === turn.turnId;

                return (
                  <li
                    key={turn.turnId}
                    className="overflow-hidden rounded-xl bg-background/45 ring-1 ring-inset ring-border/60"
                  >
                    <div className="flex items-center gap-2 px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => setOpenTurn(expanded ? null : turn.turnId)}
                        aria-expanded={expanded}
                        className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        <CaretRight
                          weight="bold"
                          className={cn(
                            "size-3 shrink-0 text-muted-foreground transition-transform",
                            expanded && "rotate-90",
                          )}
                        />
                        <span className="min-w-0 flex-1 truncate text-[calc(11.5px*var(--font-scale))] text-foreground/90">
                          {turn.prompt || t("changes.noPrompt")}
                        </span>
                        <span className="shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                          {t("changes.files", { count: turn.files.length })}
                        </span>
                        <span className="hidden shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground/70 sm:inline">
                          {formatTime(turn.createdAt)}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void restore(turn)}
                        disabled={busy}
                        className={cn(
                          "h-8 shrink-0 rounded-lg px-2.5 text-[calc(10px*var(--font-scale))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
                          confirming
                            ? "bg-destructive/10 text-destructive"
                            : "bg-foreground/[0.05] text-foreground hover:bg-foreground/[0.09]",
                        )}
                      >
                        {busy
                          ? t("changes.restoring")
                          : confirming
                            ? t("changes.restoreConfirm")
                            : t("changes.restore")}
                      </button>
                    </div>

                    {expanded ? (
                      <div className="border-t border-border/50 px-2.5 pt-1.5 pb-2">
                        <ul className="space-y-0.5">
                          {turn.files.map((file) => {
                            const key = `${turn.turnId}:${file.path}`;
                            const active = diff?.key === key;
                            const loadingDiff = diffLoading === key;

                            return (
                              <li key={key}>
                                <button
                                  type="button"
                                  onClick={() => void showDiff(turn, file.path)}
                                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-start transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                >
                                  {file.existed ? (
                                    <FileText className="size-3 shrink-0 text-muted-foreground" />
                                  ) : (
                                    <FilePlus className="size-3 shrink-0 text-foreground/70" />
                                  )}
                                  <span
                                    dir="ltr"
                                    className="min-w-0 flex-1 truncate font-mono text-[calc(10px*var(--font-scale))] text-foreground/85"
                                  >
                                    {file.relative || file.path}
                                  </span>
                                  <span className="shrink-0 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70">
                                    {sizeLabel(file.size)}
                                  </span>
                                  <span
                                    className={cn(
                                      "shrink-0 rounded-md px-1.5 py-0.5 text-[calc(8.5px*var(--font-scale))]",
                                      file.skipped
                                        ? "bg-foreground/[0.05] text-muted-foreground/70"
                                        : file.existed
                                          ? "bg-foreground/[0.035] text-muted-foreground/60"
                                          : "bg-foreground/[0.08] text-foreground/80",
                                    )}
                                  >
                                    {file.skipped
                                      ? t("changes.skipped")
                                      : file.existed
                                        ? t("changes.modified")
                                        : t("changes.new")}
                                  </span>
                                  <span className="w-8 shrink-0 text-end font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/60">
                                    {loadingDiff
                                      ? "…"
                                      : active
                                        ? t("changes.hideDiff")
                                        : t("changes.showDiff")}
                                  </span>
                                </button>

                                {active ? (
                                  <div className="my-1.5 overflow-hidden rounded-lg ring-1 ring-inset ring-border/60">
                                    {diff.value.binary ? (
                                      <p className="flex items-center gap-1.5 px-2 py-2 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                                        <WarningCircle className="size-3" />
                                        {t("changes.binary")}
                                      </p>
                                    ) : (
                                      <>
                                        <div className="flex items-center gap-3 border-b border-border/50 bg-foreground/[0.03] px-2.5 py-1.5 font-mono text-[calc(9px*var(--font-scale))] tabular-nums">
                                          <span className="text-emerald-700 dark:text-emerald-400">
                                            +{stats.added}
                                          </span>
                                          <span className="text-rose-700 dark:text-rose-400">
                                            −{stats.removed}
                                          </span>
                                        </div>
                                        <div
                                          dir="ltr"
                                          className="max-h-64 overflow-auto bg-background/60 py-1 font-mono text-[calc(10px*var(--font-scale))] leading-[1.55]"
                                        >
                                          {visibleRows.map((line, index) => (
                                            <div
                                              key={index}
                                              className={cn(
                                                "whitespace-pre px-2",
                                                line.kind === "add" &&
                                                  "bg-emerald-500/[0.08] text-emerald-900 dark:bg-emerald-400/[0.09] dark:text-emerald-200",
                                                line.kind === "remove" &&
                                                  "bg-rose-500/[0.08] text-rose-900 dark:bg-rose-400/[0.09] dark:text-rose-200",
                                                line.kind === "same" && "text-muted-foreground",
                                              )}
                                            >
                                              <span className="me-2 inline-block w-3 select-none opacity-50">
                                                {line.kind === "add"
                                                  ? "+"
                                                  : line.kind === "remove"
                                                    ? "−"
                                                    : " "}
                                              </span>
                                              {line.text || " "}
                                            </div>
                                          ))}
                                          {hiddenRows > 0 ? (
                                            <button
                                              type="button"
                                              onClick={() => setDiffExpanded(true)}
                                              className="mt-1 flex w-full items-center justify-center gap-1 border-t border-border/50 py-1 text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
                                            >
                                              {t("edit.showMore", { count: hiddenRows })}
                                            </button>
                                          ) : rows.length > 12 && diffExpanded ? (
                                            <button
                                              type="button"
                                              onClick={() => setDiffExpanded(false)}
                                              className="mt-1 flex w-full items-center justify-center gap-1 border-t border-border/50 py-1 text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
                                            >
                                              {t("edit.showLess")}
                                            </button>
                                          ) : null}
                                        </div>
                                      </>
                                    )}
                                  </div>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
