import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  Check,
  Copy,
  FloppyDisk,
  GitDiff,
  PencilSimple,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { FileIcon } from "@/components/chat/FileIcon";
import {
  highlightLines,
  hljsLanguageForPath,
  loadHighlighter,
  type CodeSegment,
} from "@/lib/code-highlight";
import { fsRead, fsWrite, isNativeFs, isVirtualPath, joinPath } from "@/lib/fs";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { diffLines, diffStats } from "@/lib/text-diff";
import { cn } from "@/lib/utils";

type FileViewProps = {
  path: string;
  /** 1-based line to scroll to and highlight. */
  line?: number;
  /** Root of the workspace that owns this file; enables disk reads. */
  workspacePath?: string;
};

type DiskFile = {
  content: string;
  binary: boolean;
  truncated: boolean;
};

/** Word-wrap glyph (not in this Phosphor version): lines bending down. */
function WrapIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3 5h18" />
      <path d="M3 12h11" />
      <path d="M14 12h6v5" />
      <path d="m17 14 3 3 3-3" />
      <path d="M3 19h11" />
    </svg>
  );
}

export function FileView({ path, line, workspacePath }: FileViewProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [disk, setDisk] = useState<DiskFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Editor state. `saved` is the baseline the draft is compared against, so a
  // successful save also resets the dirty marker and the diff.
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [discardArmed, setDiscardArmed] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);

  const timeoutRef = useRef<number | null>(null);
  const flashRef = useRef<number | null>(null);
  const targetRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const native = isNativeFs && !isVirtualPath(workspacePath);

  useEffect(() => {
    if (!native || !workspacePath) {
      setDisk(null);
      setLoading(false);
      setFailed(false);
      return;
    }

    let cancelled = false;
    setDisk(null);
    setLoading(true);
    setFailed(false);
    setEditing(false);
    setDiffOpen(false);
    setSaveError(null);

    fsRead(joinPath(workspacePath, path))
      .then((file) => {
        if (cancelled) return;
        setDisk({
          content: file.content,
          binary: file.binary,
          truncated: file.truncated,
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [native, workspacePath, path, reloadKey]);

  // A restore in the Changes panel rewrites files behind the editor. Reload
  // the buffer unless the user has unsaved edits in it.
  useEffect(() => {
    const onChanged = () => {
      if (!editing) setReloadKey((value) => value + 1);
    };
    window.addEventListener("cersei:files-changed", onChanged);
    return () => window.removeEventListener("cersei:files-changed", onChanged);
  }, [editing]);

  // A disk read is the only source now that demo workspaces are gone.
  const content = disk?.content ?? "";
  const binary = Boolean(disk?.binary);
  const truncated = Boolean(disk?.truncated);
  const lines = useMemo(
    () => content.replace(/\n$/, "").split("\n"),
    [content],
  );
  const language = (path.split(".").pop() ?? "text").toLowerCase();

  // Lazy syntax colouring for the read view (highlight.js chunk loads on
  // first use; very large files stay plain to keep scrolling cheap).
  const [coloredLines, setColoredLines] = useState<CodeSegment[][] | null>(null);

  // Word wrap is the default so long lines never need horizontal scrolling;
  // the toolbar toggle turns it off (persisted + synced across open files).
  const [wrapLines, setWrapLines] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("cersei-file-wrap") !== "0";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    const onWrap = (event: Event) => {
      const detail = (event as CustomEvent<{ wrap?: boolean }>).detail;
      if (typeof detail?.wrap === "boolean") setWrapLines(detail.wrap);
    };
    window.addEventListener("cersei:file-wrap", onWrap);
    return () => window.removeEventListener("cersei:file-wrap", onWrap);
  }, []);
  const toggleWrap = () => {
    const next = !wrapLines;
    setWrapLines(next);
    try {
      window.localStorage.setItem("cersei-file-wrap", next ? "1" : "0");
    } catch {
      /* private mode: keep the in-session choice only */
    }
    window.dispatchEvent(
      new CustomEvent("cersei:file-wrap", { detail: { wrap: next } }),
    );
  };
  useEffect(() => {
    setColoredLines(null);
    if (!content || binary || truncated || content.length > 400_000) return;
    const hljsLang = hljsLanguageForPath(path);
    if (!hljsLang) return;
    let cancelled = false;
    void loadHighlighter().then((hljs) => {
      if (cancelled || !hljs) return;
      setColoredLines(
        highlightLines(content.replace(/\n$/, ""), hljsLang, hljs),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [content, path, binary, truncated]);
  const canCopy = !loading && !failed && !binary && content.length > 0;
  const canEdit = native && !loading && !failed && !binary && !truncated;
  const dirty = editing && draft !== saved;
  const diff = useMemo(
    () => (editing && (diffOpen || dirty) ? diffLines(saved, draft) : []),
    [editing, diffOpen, dirty, saved, draft],
  );
  const stats = useMemo(() => diffStats(diff), [diff]);

  useEffect(() => {
    setCopied(false);
    setEditing(false);
    setSavedFlash(false);
    setDiscardArmed(false);
  }, [path]);

  useEffect(() => {
    if (!line || editing) return;
    // The list is plain DOM; revealing the line is enough, no editor needed.
    targetRef.current?.scrollIntoView({ block: "center" });
  }, [path, line, content, editing]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
      if (flashRef.current) window.clearTimeout(flashRef.current);
    };
  }, []);

  const copy = async () => {
    const text = editing ? draft : content;
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const startEditing = () => {
    setDraft(content);
    setSaved(content);
    setEditing(true);
    setDiffOpen(false);
    setDiscardArmed(false);
    setSaveError(null);
    window.setTimeout(() => editorRef.current?.focus(), 0);
  };

  const leaveEditing = () => {
    if (dirty && !discardArmed) {
      setDiscardArmed(true);
      return;
    }
    setEditing(false);
    setDiffOpen(false);
    setDiscardArmed(false);
    setSaveError(null);
  };

  const save = async () => {
    if (!canEdit || !workspacePath || saving) return;
    if (!dirty) {
      setEditing(false);
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      await fsWrite(joinPath(workspacePath, path), draft);
      setSaved(draft);
      setDisk((current) => ({ ...(current ?? { content: draft, binary: false, truncated: false }), content: draft }));
      setSavedFlash(true);
      toast.success(t("file.saved"));
      if (flashRef.current) window.clearTimeout(flashRef.current);
      flashRef.current = window.setTimeout(() => setSavedFlash(false), 1800);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const toolbarButton =
    "grid size-6 shrink-0 place-items-center rounded-md border border-border/80 bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/70 bg-card/40 px-3">
        <FileIcon name={path.split(/[\\/]/).pop() ?? path} />
        <span
          dir="ltr"
          className="min-w-0 truncate font-mono text-[calc(11px*var(--font-scale))] text-foreground"
        >
          {path}
        </span>
        <span className="hidden shrink-0 rounded border border-border/70 px-1 py-px font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground sm:inline">
          {language.toUpperCase()}
        </span>
        {truncated ? (
          <span
            title={t("file.truncated")}
            className="hidden shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-1 py-px text-[calc(9px*var(--font-scale))] text-amber-700 dark:text-amber-300 md:inline"
          >
            {t("file.truncated")}
          </span>
        ) : null}
        <span className="ms-auto hidden shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground sm:inline">
          {t("file.lines", { count: (editing ? draft : content).replace(/\n$/, "").split("\n").length })}
        </span>

        {dirty ? (
          <span className="shrink-0 rounded border border-amber-500/40 bg-amber-500/10 px-1 py-px font-mono text-[calc(9px*var(--font-scale))] text-amber-700 dark:text-amber-300">
            {t("file.unsaved")}
          </span>
        ) : (
          <span className="hidden shrink-0 rounded border border-border/70 px-1 py-px text-[calc(9px*var(--font-scale))] text-muted-foreground md:inline">
            {editing ? t("file.editing") : t("file.readOnly")}
          </span>
        )}

        {editing ? (
          <>
            <span className="hidden shrink-0 items-center gap-1 font-mono text-[calc(9px*var(--font-scale))] sm:flex">
              <span className="text-emerald-600 dark:text-emerald-400">+{stats.added}</span>
              <span className="text-rose-600 dark:text-rose-400">−{stats.removed}</span>
            </span>
            <button
              type="button"
              onClick={() => setDiffOpen((current) => !current)}
              title={t("file.diff")}
              aria-label={t("file.diff")}
              aria-pressed={diffOpen}
              className={cn(toolbarButton, diffOpen && "border-ring/60 bg-muted text-foreground")}
            >
              <GitDiff className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              title={t("file.save")}
              aria-label={t("file.save")}
              className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-emerald-600/40 bg-emerald-600/10 px-1.5 text-[calc(10px*var(--font-scale))] font-medium text-emerald-700 transition-colors hover:bg-emerald-600/15 disabled:opacity-50 dark:text-emerald-300"
            >
              {savedFlash ? (
                <Check weight="bold" className="size-3" />
              ) : (
                <FloppyDisk className="size-3" />
              )}
              {savedFlash ? t("file.saved") : t("file.save")}
            </button>
            <button
              type="button"
              onClick={leaveEditing}
              title={discardArmed ? t("file.discardConfirm") : t("file.closeEditor")}
              aria-label={t("file.closeEditor")}
              className={cn(
                toolbarButton,
                discardArmed && "border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-300",
              )}
            >
              <X weight="bold" className="size-3" />
            </button>
          </>
        ) : canEdit ? (
          <button
            type="button"
            onClick={startEditing}
            title={t("file.edit")}
            aria-label={t("file.edit")}
            className={toolbarButton}
          >
            <PencilSimple className="size-3" />
          </button>
        ) : null}

        {native && !editing ? (
          <button
            type="button"
            onClick={() => setReloadKey((current) => current + 1)}
            title={t("file.reload")}
            aria-label={t("file.reload")}
            className={toolbarButton}
          >
            <ArrowsClockwise className="size-3" />
          </button>
        ) : null}

        <button
          type="button"
          onClick={toggleWrap}
          aria-pressed={wrapLines}
          title={t(wrapLines ? "file.noWrap" : "file.wrap")}
          aria-label={t(wrapLines ? "file.noWrap" : "file.wrap")}
          className={cn(
            toolbarButton,
            wrapLines && "border-ring/60 bg-muted text-foreground",
          )}
        >
          <WrapIcon className="size-3" />
        </button>

        <button
          type="button"
          onClick={copy}
          disabled={!canCopy}
          className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-1.5 text-[calc(10px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          {copied ? (
            <Check weight="bold" className="size-3 text-emerald-500" />
          ) : (
            <Copy weight="regular" className="size-3" />
          )}
          {copied ? t("file.copied") : t("file.copy")}
        </button>
      </div>

      {saveError ? (
        <div className="flex items-center gap-2 border-b border-rose-500/25 bg-rose-500/[0.06] px-3 py-1.5 text-[calc(10.5px*var(--font-scale))] text-rose-700 dark:text-rose-300">
          <WarningCircle weight="fill" className="size-3.5 shrink-0" />
          {t("file.saveError")}
          <span dir="ltr" className="min-w-0 truncate font-mono text-[calc(9.5px*var(--font-scale))] opacity-80">
            {saveError}
          </span>
        </div>
      ) : null}

      {editing && diffOpen ? (
        <div className="min-h-0 flex-1 overflow-auto bg-[var(--code-bg)]">
          <div dir="ltr" className={cn(
            "py-2.5 font-mono text-[calc(11.5px*var(--font-scale))] leading-[calc(20px*var(--font-scale))]",
            wrapLines ? "w-full" : "min-w-max",
          )}>
            {diff.map((entry, index) => (
              <div
                key={index}
                className={cn(
                  "flex",
                  !wrapLines && "whitespace-pre",
                  entry.kind === "add" && "bg-emerald-500/10",
                  entry.kind === "remove" && "bg-rose-500/10",
                )}
              >
                <span
                  className={cn(
                    "w-6 shrink-0 select-none text-center",
                    entry.kind === "add"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : entry.kind === "remove"
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-muted-foreground/40",
                  )}
                >
                  {entry.kind === "add" ? "+" : entry.kind === "remove" ? "−" : " "}
                </span>
                <span
                  className={cn(
                    "pe-8 text-[var(--code-fg)]",
                    wrapLines
                      ? "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
                      : "whitespace-pre",
                    entry.kind === "remove" && "opacity-70 line-through decoration-rose-500/40",
                  )}
                >
                  {entry.text || " "}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : editing ? (
        <textarea
          ref={editorRef}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setDiscardArmed(false);
          }}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void save();
            } else if (event.key === "Tab") {
              // Keep Tab inside the editor; the file's indentation is the
              // user's, not the browser's.
              event.preventDefault();
              const target = event.currentTarget;
              const start = target.selectionStart;
              const end = target.selectionEnd;
              const next = `${draft.slice(0, start)}  ${draft.slice(end)}`;
              setDraft(next);
              window.setTimeout(() => {
                target.selectionStart = start + 2;
                target.selectionEnd = start + 2;
              }, 0);
            }
          }}
          spellCheck={false}
          wrap={wrapLines ? "soft" : "off"}
          dir="ltr"
          aria-label={t("file.edit")}
          className="min-h-0 flex-1 resize-none bg-[var(--code-bg)] p-4 font-mono text-[calc(11.5px*var(--font-scale))] leading-[calc(20px*var(--font-scale))] text-[var(--code-fg)] outline-none"
        />
      ) : (
        <div className="code-surface min-h-0 flex-1 overflow-auto">
          {loading ? (
            <div className="space-y-1.5 px-4 py-4">
              {[76, 54, 88, 42, 66, 30].map((width, index) => (
                <div
                  key={index}
                  className="skeleton-line h-2 rounded-sm"
                  style={{ width: `${width}%` }}
                />
              ))}
              <p className="pt-2 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                {t("file.loading")}
              </p>
            </div>
          ) : failed ? (
            <div className="flex items-center gap-2 px-4 py-6 text-[calc(11.5px*var(--font-scale))] text-muted-foreground">
              <WarningCircle weight="fill" className="size-4 shrink-0 text-rose-500" />
              {t("file.loadError")}
              <button
                type="button"
                onClick={() => setReloadKey((current) => current + 1)}
                className="rounded border border-border px-1.5 py-0.5 text-[calc(10px*var(--font-scale))] transition-colors hover:bg-muted hover:text-foreground"
              >
                {t("file.reload")}
              </button>
            </div>
          ) : binary ? (
            <div className="flex items-center gap-2 px-4 py-6 text-[calc(11.5px*var(--font-scale))] text-muted-foreground">
              <FileIcon name={path.split(/[\\/]/).pop() ?? path} />
              {t("file.binary")}
            </div>
          ) : (
            <div
              dir="ltr"
              className={cn(
            "py-2.5 font-mono text-[calc(11.5px*var(--font-scale))] leading-[calc(20px*var(--font-scale))]",
            wrapLines ? "w-full" : "min-w-max",
          )}
            >
              {lines.map((text, index) => (
                <div
                  key={index}
                  ref={index + 1 === line ? targetRef : undefined}
                  className={
                    index + 1 === line
                      ? "flex bg-amber-400/15 dark:bg-amber-300/10"
                      : "flex"
                  }
                >
                  <span className="sticky start-0 w-11 shrink-0 select-none bg-[var(--code-bg)] pe-3 text-end text-[calc(9.5px*var(--font-scale))] text-muted-foreground/50">
                    {index + 1}
                  </span>
                  <span
                    className={cn(
                      "pe-8 text-[var(--code-fg)]",
                      wrapLines
                        ? "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
                        : "whitespace-pre",
                    )}
                  >
                    {coloredLines?.[index]?.length ? (
                      coloredLines[index].map((segment, segmentIndex) => (
                        <span key={segmentIndex} className={segment.className}>
                          {segment.text}
                        </span>
                      ))
                    ) : (
                      (text || " ")
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
