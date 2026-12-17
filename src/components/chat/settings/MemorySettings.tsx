import { useEffect, useState } from "react";
import {
  ArrowClockwise,
  Check,
  Database,
  FloppyDisk,
  FolderSimple,
  NotePencil,
  WarningCircle,
} from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import { fsRead, fsWrite, isNativeFs, isVirtualPath, joinPath } from "@/lib/fs";
import { cn } from "@/lib/utils";
import { PrimaryButton } from "@/components/chat/settings/controls";
import {
  useMemoryPreferences,
  graphPath,
  type MemoryBackend,
  type MemoryBackendKind,
  type MemoryLayerId,
} from "@/lib/memory";

/** Files the agent reads as standing instructions before a turn. */
const MEMORY_FILES = ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"] as const;

type MemoryFile = (typeof MEMORY_FILES)[number];

/** The three tiers `cersei-memory` documents, in query order. */
const TIERS: { icon: "graph" | "files" | "instructions"; label: TKey; hint: TKey }[] =
  [
    { icon: "graph", label: "memory.tier.graph", hint: "memory.tier.graphHint" },
    { icon: "files", label: "memory.tier.flat", hint: "memory.tier.flatHint" },
    {
      icon: "instructions",
      label: "memory.tier.instructions",
      hint: "memory.tier.instructionsHint",
    },
  ];

const BACKENDS: { id: MemoryBackendKind; label: TKey; hint: TKey }[] = [
  { id: "off", label: "memory.backend.off", hint: "memory.backend.offHint" },
  { id: "full", label: "memory.backend.full", hint: "memory.backend.fullHint" },
  {
    id: "graph",
    label: "memory.backend.graph",
    hint: "memory.backend.graphHint",
  },
  { id: "flat", label: "memory.backend.flat", hint: "memory.backend.flatHint" },
  {
    id: "custom",
    label: "memory.backend.custom",
    hint: "memory.backend.customHint",
  },
];

const LAYERS: {
  id: MemoryLayerId;
  label: TKey;
  hint: TKey;
  path: string;
}[] = [
  {
    id: "managed",
    label: "memory.layer.managed",
    hint: "memory.layer.managedHint",
    path: "~/.claude/rules/*.md",
  },
  {
    id: "user",
    label: "memory.layer.user",
    hint: "memory.layer.userHint",
    path: "~/.claude/CLAUDE.md",
  },
  {
    id: "project",
    label: "memory.layer.project",
    hint: "memory.layer.projectHint",
    path: "CLAUDE.md",
  },
  {
    id: "local",
    label: "memory.layer.local",
    hint: "memory.layer.localHint",
    path: ".claude/CLAUDE.md",
  },
  {
    id: "agents",
    label: "memory.layer.agents",
    hint: "memory.layer.agentsHint",
    path: "AGENTS.md",
  },
  {
    id: "memory",
    label: "memory.layer.memory",
    hint: "memory.layer.memoryHint",
    path: "~/.claude/projects/<project>/memory/MEMORY.md",
  },
];

/**
 * Standing instructions live in Markdown files. The editor writes straight to
 * disk, so the next turn picks the text up without a restart; a file that does
 * not exist yet is created on first save.
 *
 * The backend selector is the single implementation used by both settings
 * panels: pass `backend`/`onBackendChange` to bind it to an agent profile, or
 * omit them to edit the shared memory preference.
 */
export function MemorySettings({
  workspacePath,
  backend: backendProp,
  onBackendChange,
  layers: layersProp,
  onLayersChange,
  disabled = false,
}: {
  workspacePath: string;
  backend?: MemoryBackend;
  onBackendChange?: (next: MemoryBackend) => void;
  layers?: MemoryLayerId[];
  onLayersChange?: (next: MemoryLayerId[]) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const native = isNativeFs && !isVirtualPath(workspacePath);
  const { preferences, update } = useMemoryPreferences();

  const [file, setFile] = useState<MemoryFile>("CLAUDE.md");
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState("");
  const [missing, setMissing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (!native) {
      setDraft("");
      setSaved("");
      setMissing(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    fsRead(joinPath(workspacePath, file))
      .then((result) => {
        if (cancelled) return;
        setDraft(result.content);
        setSaved(result.content);
        setMissing(false);
      })
      .catch(() => {
        if (cancelled) return;
        // A missing memory file is the normal first-run case.
        setDraft("");
        setSaved("");
        setMissing(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [native, workspacePath, file]);

  const dirty = draft !== saved;

  const save = async () => {
    if (!native || saving) return;
    setSaving(true);
    setError(null);
    try {
      await fsWrite(joinPath(workspacePath, file), draft);
      setSaved(draft);
      setMissing(false);
      setFlash(true);
      window.setTimeout(() => setFlash(false), 1600);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const toggleLayer = (id: MemoryLayerId) => {
    if (disabled) return;
    const source = layersProp ?? preferences.layers;
    const layers = source.includes(id)
      ? source.filter((layer) => layer !== id)
      : [...source, id];
    if (onLayersChange) onLayersChange(layers);
    else update({ layers });
  };

  const activeLayers = layersProp ?? preferences.layers;
  const backend = backendProp ?? preferences.backend;
  const usesGraph = backend.kind === "full" || backend.kind === "graph";
  const applyBackend = (next: MemoryBackend) => {
    if (onBackendChange) onBackendChange(next);
    else update({ backend: next });
  };
  const setBackendKind = (kind: MemoryBackendKind) => {
    // Leaving the graph backends must also drop a `.grafeo` path; the file
    // backend would otherwise treat it as a directory name.
    const graphFile = backend.path.trim().toLowerCase().endsWith(".grafeo");
    applyBackend({
      kind,
      path:
        kind === "full" || kind === "graph"
          ? graphPath(backend.path)
          : graphFile
            ? ""
            : backend.path,
    });
  };

  const tab = (entry: MemoryFile) => (
    <button
      key={entry}
      type="button"
      onClick={() => setFile(entry)}
      aria-pressed={file === entry}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-md border px-2 font-mono text-[calc(10px*var(--font-scale))] transition-colors",
        file === entry
          ? "border-foreground/25 bg-muted text-foreground"
          : "border-border bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
    >
      <NotePencil className="size-3" />
      {entry}
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-border/70 bg-card/60 px-2.5 py-2">
        <div className="flex items-center gap-2">
          <ArrowClockwise className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
              {t("memory.tier.title")}
            </span>
            <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
              {t("memory.tier.hint")}
            </span>
          </span>
          <span className="shrink-0 rounded border border-border/60 px-1.5 py-0.5 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground">
            {t("memory.tier.count")}
          </span>
        </div>
        <div className="mt-2 grid gap-1 sm:grid-cols-3">
          {TIERS.map((tier) => (
            <span
              key={tier.label}
              className="flex min-w-0 items-center gap-1.5 rounded border border-border/60 bg-background/40 px-1.5 py-1"
            >
              {tier.icon === "graph" ? (
                <Database className="size-3 shrink-0 text-muted-foreground" />
              ) : tier.icon === "files" ? (
                <FolderSimple className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                <NotePencil className="size-3 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-[calc(10px*var(--font-scale))] font-medium text-foreground">
                  {t(tier.label)}
                </span>
                <span className="block truncate text-[calc(10px*var(--font-scale))] text-muted-foreground">
                  {t(tier.hint)}
                </span>
              </span>
            </span>
          ))}
        </div>
      </div>

      <div className="rounded-md border border-border/70 bg-card/60 px-2.5 py-2">
        <div className="flex items-center gap-2">
          <Database className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
              {t("memory.backend.title")}
            </span>
            <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
              {t("memory.backend.hint")}
            </span>
          </span>
        </div>

        <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {BACKENDS.map((entry) => {
            const active = backend.kind === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                disabled={disabled}
                onClick={() => setBackendKind(entry.id)}
                aria-pressed={active}
                className={cn(
                  "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-start transition-colors disabled:opacity-70",
                  active
                    ? "border-foreground/25 bg-muted/50"
                    : "border-border bg-card hover:bg-muted/40",
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border",
                    active
                      ? "border-foreground bg-foreground text-background"
                      : "border-border bg-background text-transparent",
                  )}
                >
                  <Check weight="bold" className="size-2" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                    {t(entry.label)}
                  </span>
                  <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                    {t(entry.hint)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex items-center gap-1.5">
          <span className="shrink-0 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground">
            {t("memory.backend.path")}
          </span>
          <input
            value={backend.path}
            disabled={disabled || backend.kind === "off"}
            onChange={(event) =>
              applyBackend({ ...backend, path: event.target.value })
            }
            onBlur={() => {
              if (!usesGraph) return;
              applyBackend({ ...backend, path: graphPath(backend.path) });
            }}
            placeholder={t("memory.backend.pathPlaceholder")}
            dir="ltr"
            spellCheck={false}
            className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 font-mono text-[calc(10px*var(--font-scale))] text-foreground outline-none transition-colors focus:border-ring focus:ring-1 focus:ring-ring/30"
          />
          <span className="shrink-0 rounded border border-border/60 px-1 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground/70">
            {usesGraph ? t("memory.backend.engine") : t("memory.backend.directory")}
          </span>
        </div>

        <div className="mt-2 grid gap-1 text-[calc(10px*var(--font-scale))] text-muted-foreground sm:grid-cols-2">
          <span className="flex min-w-0 items-center gap-1">
            <ArrowClockwise className="size-3 shrink-0" />
            <span className="truncate">{t("memory.backend.autoCompact")}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1">
            <NotePencil className="size-3 shrink-0" />
            <span className="truncate">{t("memory.backend.session")}</span>
          </span>
        </div>
        <p className="mt-1 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
          {t("memory.backend.autoCompactHint")}
        </p>
      </div>

      <div className="flex items-center gap-2 pt-1">
        <NotePencil className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
            {t("memory.layers.title")}
          </span>
          <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
            {t("memory.layers.hint")}
          </span>
        </span>
      </div>

      <div className="grid gap-1.5 sm:grid-cols-2">
        {LAYERS.map((layer) => {
          const active = activeLayers.includes(layer.id);
          return (
            <button
              key={layer.id}
              type="button"
              disabled={disabled}
              onClick={() => toggleLayer(layer.id)}
              aria-pressed={active}
              className={cn(
                "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-start transition-colors disabled:opacity-70",
                active
                  ? "border-foreground/25 bg-muted/50"
                  : "border-border bg-card hover:bg-muted/40",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border",
                  active
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-background text-transparent",
                )}
              >
                <Check weight="bold" className="size-2" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                  {t(layer.label)}
                </span>
                <span className="mt-0.5 block font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
                  {layer.path}
                </span>
                <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                  {t(layer.hint)}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {MEMORY_FILES.map(tab)}
        <span className="ms-auto flex items-center gap-1 font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
          <FolderSimple className="size-3" />
          <span dir="ltr" className="max-w-[180px] truncate">
            {workspacePath || t("memory.noWorkspace")}
          </span>
        </span>
      </div>

      {!native ? (
        <p className="rounded-md border border-amber-500/30 bg-amber-500/[0.07] px-2.5 py-2 text-[calc(10.5px*var(--font-scale))] leading-5 text-foreground/85">
          {t("memory.nativeOnly")}
        </p>
      ) : null}

      <textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        readOnly={!native || loading}
        placeholder={t("memory.placeholder")}
        rows={8}
        spellCheck={false}
        aria-label={file}
        className="w-full resize-y rounded-md border border-border bg-card px-2.5 py-2 font-mono text-[calc(11px*var(--font-scale))] leading-5 text-foreground outline-none transition-colors placeholder:font-sans placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/30 read-only:opacity-70"
      />

      <div className="flex flex-wrap items-center gap-2">
        <PrimaryButton onClick={() => void save()} disabled={!native || !dirty || saving}>
          {flash ? <Check weight="bold" className="size-3" /> : <FloppyDisk className="size-3" />}
          {flash ? t("memory.saved") : t("memory.save")}
        </PrimaryButton>
        <button
          type="button"
          onClick={() => {
            setDraft(saved);
            setError(null);
          }}
          disabled={!dirty}
          className="flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        >
          <ArrowClockwise className="size-3" />
          {t("memory.revert")}
        </button>

        <span className="ms-auto font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
          {missing
            ? t("memory.missing")
            : dirty
              ? t("memory.unsaved")
              : t("memory.synced", { lines: draft.split("\n").length })}
        </span>
      </div>

      {error ? (
        <p className="flex items-center gap-1.5 text-[calc(10px*var(--font-scale))] text-rose-600 dark:text-rose-400">
          <WarningCircle weight="fill" className="size-3 shrink-0" />
          {t("memory.error")}
          <span dir="ltr" className="truncate font-mono opacity-80">
            {error}
          </span>
        </p>
      ) : (
        <p className="text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
          {t("memory.hint")}
        </p>
      )}

    </div>
  );
}
