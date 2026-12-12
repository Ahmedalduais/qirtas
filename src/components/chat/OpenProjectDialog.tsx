import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ClockCounterClockwise,
  FolderOpen,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import { fsList, isNativeFs, type FsListing } from "@/lib/fs";
import { useFocusTrap } from "@/lib/use-focus-trap";
import {
  forgetProject,
  loadRecentProjects,
  type RecentProject,
} from "@/lib/recent-projects";
import { cn } from "@/lib/utils";

export type OpenProjectRequest = {
  path: string;
  name: string;
  /** `null` in the browser preview, where disk access is unavailable. */
  listing: FsListing | null;
};

type OpenProjectDialogProps = {
  open: boolean;
  onClose: () => void;
  onOpen: (project: OpenProjectRequest) => void;
};

function errorKey(error: unknown): TKey {
  const code = typeof error === "string" ? error : "";
  switch (code) {
    case "missing-path":
      return "project.error.missing";
    case "relative-path":
      return "project.error.relative";
    case "not-found":
      return "project.error.notFound";
    case "not-a-directory":
      return "project.error.notDirectory";
    default:
      return "project.error.generic";
  }
}

function lastSegment(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Opens a folder from disk. The dialog validates the path with `fs_list`
 * before the workspace is created, so a typo produces a message here instead
 * of an empty sidebar.
 */
export function OpenProjectDialog({
  open,
  onClose,
  onOpen,
}: OpenProjectDialogProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, panelRef);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);
  const [recent, setRecent] = useState<RecentProject[]>([]);

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecentProjects());
    setError(null);
    setBusy(false);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const openPath = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) {
      setError("project.error.missing");
      return;
    }
    setError(null);

    if (!isNativeFs) {
      onOpen({ path: trimmed, name: lastSegment(trimmed), listing: null });
      return;
    }

    setBusy(true);
    try {
      const listing = await fsList(trimmed);
      onOpen({ path: listing.root, name: listing.name, listing });
    } catch (failure) {
      setError(errorKey(failure));
    } finally {
      setBusy(false);
    }
  };

  const removeRecent = (entry: RecentProject) => {
    forgetProject(entry.path);
    setRecent(loadRecentProjects());
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("project.close")}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-background/70 backdrop-blur-[2px]"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("project.open")}
        className="animate-rise relative w-full max-w-[520px] overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
      >
        <div className="flex items-start gap-3 border-b border-border/80 px-5 py-4">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/50">
            <FolderOpen weight="duotone" className="size-4.5 text-foreground/80" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[calc(14px*var(--font-scale))] font-semibold tracking-tight">
              {t("project.open")}
            </h2>
            <p className="mt-0.5 text-[calc(11.5px*var(--font-scale))] leading-5 text-muted-foreground">
              {t("project.desc")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("project.close")}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X weight="bold" className="size-3.5" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <div>
            <label
              htmlFor="open-project-path"
              className="mb-1.5 block text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground"
            >
              {t("project.path")}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="open-project-path"
                ref={inputRef}
                value={path}
                onChange={(event) => {
                  setPath(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void openPath(path);
                  }
                }}
                placeholder={t("project.pathPlaceholder")}
                dir="ltr"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(error)}
                className={cn(
                  "h-8 min-w-0 flex-1 rounded-md border bg-background px-2.5 font-mono text-[calc(11.5px*var(--font-scale))] text-foreground outline-none transition-colors placeholder:text-muted-foreground",
                  error
                    ? "border-rose-500/60 focus:border-rose-500 focus:ring-1 focus:ring-rose-500/30"
                    : "border-border focus:border-ring focus:ring-1 focus:ring-ring/25",
                )}
              />
              <button
                type="button"
                onClick={() => void openPath(path)}
                disabled={busy}
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-foreground px-3 text-[calc(11.5px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {busy ? t("project.checking") : t("project.openAction")}
                <ArrowRight weight="bold" className="size-3 rtl:-scale-x-100" />
              </button>
            </div>

            {error ? (
              <p
                role="alert"
                className="mt-1.5 flex items-start gap-1.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-rose-600 dark:text-rose-400"
              >
                <WarningCircle weight="fill" className="mt-0.5 size-3 shrink-0" />
                {t(error)}
              </p>
            ) : null}

            {!isNativeFs ? (
              <p className="mt-1.5 rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-1.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-amber-700 dark:text-amber-300">
                {t("project.previewHint")}
              </p>
            ) : null}
          </div>

          <section>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-[calc(10px*var(--font-scale))] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              <ClockCounterClockwise className="size-3.5" />
              {t("project.recent")}
            </h3>

            {recent.length === 0 ? (
              <p className="px-0.5 py-2 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                {t("project.emptyRecent")}
              </p>
            ) : (
              <div className="max-h-44 space-y-0.5 overflow-y-auto">
                {recent.map((entry) => (
                  <div
                    key={entry.path}
                    className="group flex items-center gap-1 rounded-md pe-1 transition-colors hover:bg-muted/50"
                  >
                    <button
                      type="button"
                      onClick={() => void openPath(entry.path)}
                      title={entry.path}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-start"
                    >
                      <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
                          {entry.name}
                        </span>
                        <span
                          dir="ltr"
                          className="block truncate font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
                        >
                          {entry.path}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRecent(entry)}
                      title={t("project.removeRecent")}
                      aria-label={t("project.removeRecent")}
                      className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Trash className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
