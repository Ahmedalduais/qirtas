import { useEffect, useRef, useState } from "react";
import {
  ArrowsClockwise,
  Database,
  DownloadSimple,
  Eraser,
  FileMd,
  UploadSimple,
  WarningCircle,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import {
  buildBackup,
  clearLocalData,
  clearTranscripts,
  downloadText,
  exportAllSessions,
  formatBytes,
  restoreBackup,
  stamp,
  storageUsage,
  storedEntries,
} from "@/lib/app-data";
import {
  PrimaryButton,
  SettingsHero,
  SettingsSection,
} from "@/components/chat/settings/controls";

type Pending = "transcripts" | "everything" | null;

/**
 * Backup, export and reset. Destructive buttons need a second click, and the
 * page reloads afterwards so every provider re-reads its storage.
 */
export function DataSettings() {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);
  const [usage, setUsage] = useState(() => storageUsage());
  const [entries, setEntries] = useState(() => storedEntries());
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    setUsage(storageUsage());
    setEntries(storedEntries());
  };

  useEffect(() => {
    refresh();
  }, []);

  const flash = (message: string) => {
    setNotice(message);
    setError(null);
    window.setTimeout(() => setNotice(null), 2400);
  };

  const reloadSoon = () => {
    window.setTimeout(() => window.location.reload(), 500);
  };

  const backup = async () => {
    setBusy(true);
    setError(null);
    try {
      const file = await buildBackup();
      downloadText(
        `cersei-backup-${stamp()}.json`,
        JSON.stringify(file, null, 2),
        "application/json",
      );
      flash(t("data.backupDone", { count: file.sessions.length }));
    } catch {
      setError(t("data.failed"));
    } finally {
      setBusy(false);
    }
  };

  const exportSessions = async () => {
    setBusy(true);
    setError(null);
    try {
      const bundle = await exportAllSessions();
      if (bundle.count === 0) {
        setError(t("data.noSessions"));
        return;
      }
      downloadText(bundle.filename, bundle.markdown, "text/markdown");
      flash(t("data.exportDone", { count: bundle.count }));
    } catch {
      setError(t("data.failed"));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const text = await file.text();
      const result = restoreBackup(text);
      flash(t("data.restored", { count: result.restored }));
      refresh();
      reloadSoon();
    } catch {
      setError(t("data.restoreFailed"));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const clear = (target: Exclude<Pending, null>) => {
    if (pending !== target) {
      setPending(target);
      return;
    }
    setPending(null);
    if (target === "transcripts") {
      const removed = clearTranscripts();
      flash(t("data.clearedTranscripts", { count: removed }));
      refresh();
      reloadSoon();
      return;
    }
    const removed = clearLocalData();
    flash(t("data.clearedAll", { count: removed }));
    refresh();
    reloadSoon();
  };

  const dangerButton =
    "flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/[0.07] px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium text-rose-700 transition-colors hover:bg-rose-500/15 disabled:pointer-events-none disabled:opacity-50 dark:text-rose-300";

  return (
    <div className="mx-auto w-full max-w-[880px] space-y-4">
      <SettingsHero
        icon={<Database weight="regular" className="size-5" />}
        title={t("settings.tab.data")}
        description={t("settings.data.desc")}
      >
        <span className="hidden font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground sm:inline">
          {t("data.usage", {
            keys: usage.keys,
            size: formatBytes(usage.bytes),
          })}
        </span>
      </SettingsHero>

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-xl border border-border/60 bg-card/25 px-3 py-2">
          <p className="truncate text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
            {t("data.stat.keys")}
          </p>
          <p className="mt-0.5 font-mono text-[calc(14px*var(--font-scale))] font-semibold leading-5 tabular-nums">
            {usage.keys}
          </p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card/25 px-3 py-2">
          <p className="truncate text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
            {t("data.stat.size")}
          </p>
          <p className="mt-0.5 font-mono text-[calc(14px*var(--font-scale))] font-semibold leading-5 tabular-nums">
            {formatBytes(usage.bytes)}
          </p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card/25 px-3 py-2">
          <p className="truncate text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
            {t("data.stat.entries")}
          </p>
          <p className="mt-0.5 font-mono text-[calc(14px*var(--font-scale))] font-semibold leading-5 tabular-nums">
            {entries.length}
          </p>
        </div>
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <SettingsSection
          icon={<Database className="size-4" />}
          title={t("data.storage")}
          description={t("data.storageDesc")}
        >
          <div className="max-h-72 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/60 bg-background/60">
            {entries.length === 0 ? (
              <p className="px-3 py-3 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                {t("data.empty")}
              </p>
            ) : (
              entries.map((entry) => (
                <div
                  key={entry.key}
                  className="flex items-center justify-between gap-3 px-3 py-1.5"
                >
                  <span
                    dir="ltr"
                    className="min-w-0 truncate font-mono text-[calc(10px*var(--font-scale))] text-foreground/80"
                  >
                    {entry.key}
                  </span>
                  <span className="shrink-0 font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                    {formatBytes(entry.bytes)}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <PrimaryButton onClick={() => void backup()} disabled={busy}>
              <DownloadSimple className="size-3" />
              {t("data.backup")}
            </PrimaryButton>
            <PrimaryButton onClick={() => fileRef.current?.click()} disabled={busy}>
              <UploadSimple className="size-3" />
              {t("data.restore")}
            </PrimaryButton>
            <PrimaryButton onClick={refresh} disabled={busy}>
              <ArrowsClockwise className="size-3" />
              {t("data.refresh")}
            </PrimaryButton>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void restore(file);
              }}
            />
          </div>
          <p className="mt-1.5 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
            {t("data.backupHint")}
          </p>
        </SettingsSection>

        <div className="space-y-3">
          <SettingsSection
            icon={<FileMd className="size-4" />}
            title={t("data.sessions")}
            description={t("data.sessionsDesc")}
          >
            <PrimaryButton onClick={() => void exportSessions()} disabled={busy}>
              <DownloadSimple className="size-3" />
              {t("data.exportSessions")}
            </PrimaryButton>
          </SettingsSection>

          <SettingsSection
            icon={<Eraser className="size-4" />}
            title={t("data.reset")}
            description={t("data.resetDesc")}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => clear("transcripts")}
                disabled={busy}
                className={dangerButton}
              >
                <Eraser className="size-3" />
                {pending === "transcripts"
                  ? t("data.confirm")
                  : t("data.clearTranscripts")}
              </button>
              <button
                type="button"
                onClick={() => clear("everything")}
                disabled={busy}
                className={dangerButton}
              >
                <WarningCircle className="size-3" />
                {pending === "everything"
                  ? t("data.confirm")
                  : t("data.clearAll")}
              </button>
              {pending ? (
                <button
                  type="button"
                  onClick={() => setPending(null)}
                  className="h-8 rounded-lg px-2 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {t("common.cancel")}
                </button>
              ) : null}
            </div>
            <p className="mt-1.5 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
              {t("data.resetHint")}
            </p>
          </SettingsSection>
        </div>
      </div>

      <div className="min-h-5 px-1 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground">
        {error ? (
          <span className="text-rose-600 dark:text-rose-400">{error}</span>
        ) : (
          <span aria-live="polite">{notice}</span>
        )}
      </div>
    </div>
  );
}
