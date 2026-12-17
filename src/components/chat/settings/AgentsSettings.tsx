import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowsMerge,
  Brain,
  ChatText,
  Check,
  Copy,
  Cpu,
  Gauge,
  LockSimple,
  Plus,
  PuzzlePiece,
  Robot,
  ShieldCheck,
  Swap,
  Trash,
  UsersThree,
  Wrench,
} from "@phosphor-icons/react";
import {
  AGENT_TOOL_GROUPS,
  agentToolLabelKey,
  THINKING_LEVEL_BUDGETS,
  thinkingBudgetForLevel,
  workingToolIds,
  type AgentScope,
  type PermissionPolicy,
  type ThinkingLevel,
} from "@/lib/agent-settings";
import {
  EMPTY_PROFILE_DEFAULTS,
  duplicateProfile,
  uniqueProfileId,
  useAgentProfiles,
  type AgentProfile,
} from "@/lib/agent-profiles";
import { useI18n, type TKey } from "@/lib/i18n";
import {
  CheckRow,
  Field,
  SettingsHero,
  ToggleRow,
  inputClass,
} from "@/components/chat/settings/controls";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { MemorySettings } from "@/components/chat/settings/MemorySettings";
import { useMcpServers, useSkills } from "@/lib/mcp";
import { useProviders } from "@/lib/providers";

const PERMISSIONS: { id: PermissionPolicy; label: TKey; hint: TKey }[] = [
  { id: "ask", label: "agent.perm.ask", hint: "agent.perm.askHint" },
  {
    id: "read-only",
    label: "agent.perm.readOnly",
    hint: "agent.perm.readOnlyHint",
  },
  {
    id: "allow-all",
    label: "agent.perm.allowAll",
    hint: "agent.perm.allowAllHint",
  },
  {
    id: "deny-all",
    label: "agent.perm.denyAll",
    hint: "agent.perm.denyAllHint",
  },
];

const THINKING_LEVEL_OPTIONS: {
  id: ThinkingLevel;
  label: TKey;
  hint: TKey;
}[] = [
  { id: "off", label: "agents.thinkingOff", hint: "agents.thinkingOffDesc" },
  { id: "low", label: "agents.thinkingLow", hint: "agents.thinkingLowDesc" },
  {
    id: "medium",
    label: "agents.thinkingMedium",
    hint: "agents.thinkingMediumDesc",
  },
  { id: "high", label: "agents.thinkingHigh", hint: "agents.thinkingHighDesc" },
  { id: "max", label: "agents.thinkingMax", hint: "agents.thinkingMaxDesc" },
];

type AgentTabId =
  | "prompt"
  | "model"
  | "tools"
  | "extensions"
  | "limits"
  | "permissions"
  | "memory";

const AGENT_TABS: {
  id: AgentTabId;
  labelKey: TKey;
  icon: ReactNode;
}[] = [
  {
    id: "prompt",
    labelKey: "agents.tab.prompt",
    icon: <ChatText weight="regular" className="size-3.5" />,
  },
  {
    id: "model",
    labelKey: "agents.tab.model",
    icon: <Cpu weight="regular" className="size-3.5" />,
  },
  {
    id: "tools",
    labelKey: "agents.tab.tools",
    icon: <Wrench weight="regular" className="size-3.5" />,
  },
  {
    id: "extensions",
    labelKey: "agents.tab.extensions",
    icon: <PuzzlePiece weight="regular" className="size-3.5" />,
  },
  {
    id: "limits",
    labelKey: "agents.tab.limits",
    icon: <Gauge weight="regular" className="size-3.5" />,
  },
  {
    id: "permissions",
    labelKey: "agents.tab.permissions",
    icon: <ShieldCheck weight="regular" className="size-3.5" />,
  },
  {
    id: "memory",
    labelKey: "agents.tab.memory",
    icon: <Brain weight="regular" className="size-3.5" />,
  },
];

const PROMPT_MODES: {
  id: AgentProfile["promptMode"];
  labelKey: TKey;
  descKey: TKey;
  icon: ReactNode;
}[] = [
  {
    id: "merge",
    labelKey: "agents.promptModeMerge",
    descKey: "agents.promptModeMergeDesc",
    icon: <ArrowsMerge weight="regular" className="size-3.5" />,
  },
  {
    id: "append",
    labelKey: "agents.promptModeAppend",
    descKey: "agents.promptModeAppendDesc",
    icon: <Plus weight="bold" className="size-3.5" />,
  },
  {
    id: "replace",
    labelKey: "agents.promptModeReplace",
    descKey: "agents.promptModeReplaceDesc",
    icon: <Swap weight="regular" className="size-3.5" />,
  },
];

/**
 * One tab body. The tab bar already names the area, so a single-section tab
 * only needs its description; the extensions tab passes a title per panel.
 */
function AgentPanel({
  title,
  description,
  children,
}: {
  title?: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border/60 bg-card/30 p-4">
      {title ? (
        <h3 className="mb-0.5 text-[calc(12.5px*var(--font-scale))] font-semibold leading-5">
          {title}
        </h3>
      ) : null}
      <p className="text-[calc(11px*var(--font-scale))] leading-5 text-muted-foreground">
        {description}
      </p>
      <div className="mt-3.5">{children}</div>
    </section>
  );
}

function numberValue(value: string, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** "All enabled" vs "only the boxes I tick" for skills and MCP servers. */
function ScopeToggle({
  value,
  onChange,
  disabled,
}: {
  value: AgentScope;
  onChange: (next: AgentScope) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="mb-2 inline-flex rounded-lg border border-border/60 bg-background/60 p-0.5">
      {(["all", "selected"] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          onClick={() => onChange(mode)}
          aria-pressed={value === mode}
          className={cn(
            "h-6 rounded-md px-2 text-[calc(10px*var(--font-scale))] font-medium transition-colors disabled:opacity-60",
            value === mode
              ? "bg-foreground text-background shadow-xs"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t(mode === "all" ? "agents.scopeAll" : "agents.scopeSelected")}
        </button>
      ))}
    </div>
  );
}

export function AgentsSettings({ workspacePath }: { workspacePath: string }) {
  const { t } = useI18n();
  const { profiles, loading, error, save, remove } = useAgentProfiles();
  const { servers } = useMcpServers();
  const { skills } = useSkills(workspacePath);
  const { providers, defaultId } = useProviders();
  const [selectedId, setSelectedId] = useState<string>("");
  const [tab, setTab] = useState<AgentTabId>("prompt");
  const [draft, setDraft] = useState<AgentProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<AgentProfile | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const savingRef = useRef(false);
  /** A change arrived while a save was in flight; save the newest draft next. */
  const resaveRef = useRef(false);
  const draftRef = useRef<AgentProfile | null>(null);

  draftRef.current = draft;

  /**
   * The managed agent (the general one) is owned by the app: it never enters the
   * edit form. It stays in the picker as a locked row with a Duplicate button.
   */
  const editable = useMemo(
    () => profiles.filter((profile) => !profile.managed),
    [profiles],
  );
  const managed = useMemo(
    () => profiles.find((profile) => profile.managed) ?? null,
    [profiles],
  );

  useEffect(() => {
    if (editable.length === 0) return;
    if (editable.some((profile) => profile.id === selectedId)) return;
    // Prefer the user's own agent over a read-only built-in.
    const preferred =
      editable.find((profile) => !profile.builtin) ?? editable[0];
    setSelectedId(preferred.id);
  }, [editable, selectedId]);

  useEffect(() => {
    const found = editable.find((profile) => profile.id === selectedId);
    if (!found) {
      setDraft(null);
      return;
    }
    setDraft((current) =>
      current && current.id === found.id ? current : found,
    );
  }, [editable, selectedId]);

  const readOnly = Boolean(draft?.builtin);

  /**
   * Saves the newest draft.
   *
   * A change made while a request is in flight is queued instead of dropped:
   * the previous code returned early, so the last edit was silently lost when
   * the user kept typing during a save. The queued run reads `draftRef`, which
   * always points at the latest edit.
   */
  const runSave = useCallback(async () => {
    const current = draftRef.current;
    if (!current || current.builtin) return;
    if (savingRef.current) {
      resaveRef.current = true;
      return;
    }
    savingRef.current = true;
    try {
      await save(current);
      setSavedAt(Date.now());
      setSaveError(null);
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      savingRef.current = false;
      if (resaveRef.current) {
        resaveRef.current = false;
        void runSave();
      }
    }
  }, [save]);

  useEffect(() => {
    if (!draft || draft.builtin) return;
    const timer = window.setTimeout(() => void runSave(), 600);
    return () => window.clearTimeout(timer);
  }, [draft, runSave]);

  const patch = (next: Partial<AgentProfile>) => {
    setDraft((current) => (current ? { ...current, ...next } : current));
  };

  const toggleTool = (tool: string) => {
    if (!draft || readOnly) return;
    const tools = draft.tools.includes(tool as AgentProfile["tools"][number])
      ? draft.tools.filter((entry) => entry !== tool)
      : [...draft.tools, tool as AgentProfile["tools"][number]];
    patch({ tools });
  };

  /** Add or remove one MCP server / skill from the selected agent's allowlist. */
  const toggleName = (field: "mcpServers" | "skills", name: string) => {
    if (!draft || readOnly) return;
    const list = draft[field];
    patch({
      [field]: list.includes(name)
        ? list.filter((entry) => entry !== name)
        : [...list, name],
    });
  };

  const createProfile = async () => {
    setBusy(true);
    setSaveError(null);
    try {
      const profile: AgentProfile = {
        schemaVersion: 1,
        id: uniqueProfileId(profiles, "new-agent"),
        name: t("agents.defaultName"),
        description: "",
        short: "NA",
        builtin: false,
        managed: false,
        systemPrompt: "",
        promptMode: EMPTY_PROFILE_DEFAULTS.promptMode,
        tools: EMPTY_PROFILE_DEFAULTS.tools,
        permissionPolicy: EMPTY_PROFILE_DEFAULTS.permissionPolicy,
        maxTurns: EMPTY_PROFILE_DEFAULTS.maxTurns,
        maxTokens: EMPTY_PROFILE_DEFAULTS.maxTokens,
        temperature: EMPTY_PROFILE_DEFAULTS.temperature,
        thinkingLevel: EMPTY_PROFILE_DEFAULTS.thinkingLevel,
        thinkingBudget: EMPTY_PROFILE_DEFAULTS.thinkingBudget,
        autoCompact: EMPTY_PROFILE_DEFAULTS.autoCompact,
        compactThreshold: EMPTY_PROFILE_DEFAULTS.compactThreshold,
        mcpServers: [],
        skills: [],
        // A new agent starts with nothing; it does not inherit every server
        // and skill the user has enabled globally.
        mcpMode: EMPTY_PROFILE_DEFAULTS.mcpMode,
        skillsMode: EMPTY_PROFILE_DEFAULTS.skillsMode,
        memoryBackend: { ...EMPTY_PROFILE_DEFAULTS.memoryBackend },
        memoryLayers: [...EMPTY_PROFILE_DEFAULTS.memoryLayers],
        provider: EMPTY_PROFILE_DEFAULTS.provider,
        model: EMPTY_PROFILE_DEFAULTS.model,
        createdAt: null,
        updatedAt: null,
      };
      const saved = await save(profile);
      setDraft(saved);
      setSelectedId(saved.id);
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async (source: AgentProfile) => {
    setBusy(true);
    setSaveError(null);
    try {
      const copy = duplicateProfile(profiles, source);
      const saved = await save(copy);
      setDraft(saved);
      setSelectedId(saved.id);
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const destroy = (profile: AgentProfile) => {
    if (profile.builtin) return;
    setPendingDelete(profile);
  };

  const confirmDestroy = async () => {
    const profile = pendingDelete;
    if (!profile) return;
    setPendingDelete(null);
    setBusy(true);
    setSaveError(null);
    try {
      await remove(profile.id);
      const next = editable.find((entry) => entry.id !== profile.id);
      setSelectedId(next?.id ?? "");
      setDraft(next ?? null);
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  // The managed general profile stores the "*" wildcard: it means every
  // working tool (the runtime expands it), so count and checkboxes must
  // reflect the expanded set, not the one literal entry.
  const hasWildcardTools =
    draft !== null && (draft.tools as string[]).includes("*");
  const toolCount = useMemo(
    () =>
      !draft
        ? 0
        : hasWildcardTools
          ? workingToolIds().length
          : draft.tools.length,
    [draft, hasWildcardTools],
  );

  const providerLabel = draft
    ? (providers.find(
        (entry) => entry.id === draft.provider || entry.kind === draft.provider,
      )?.name ?? t("agents.providerDefault"))
    : "";
  const modelLabel = draft?.model.trim() || t("agents.modelDefault");
  const permissionLabel = draft
    ? t(
        PERMISSIONS.find((entry) => entry.id === draft.permissionPolicy)
          ?.label ?? "agent.perm.ask",
      )
    : "";

  return (
    <div className="min-h-[420px] space-y-4">
      <SettingsHero
        icon={<Robot weight="regular" className="size-5" />}
        title={t("settings.tab.agents")}
        description={t("settings.agents.desc")}
      >
        <span className="hidden rounded-full border border-border/60 bg-card/50 px-2.5 py-1 font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground sm:inline">
          {editable.length + (managed ? 1 : 0)}
        </span>
      </SettingsHero>

      <div className="grid items-start gap-3 xl:grid-cols-[250px_minmax(0,1fr)]">
        <aside className="rounded-xl border border-border/60 bg-card/25 p-2 xl:sticky xl:top-0">
          <div className="mb-1.5 flex items-center justify-between gap-2 px-1.5 pt-1">
            <span className="text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground">
              {t("settings.tab.agents")}
            </span>
            <button
              type="button"
              onClick={() => void createProfile()}
              disabled={busy}
              title={t("agents.new")}
              aria-label={t("agents.new")}
              className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
            >
              <Plus weight="bold" className="size-3" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1 xl:grid-cols-1">
        {managed ? (
          <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 p-2">
            <span className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground/[0.08] font-mono text-[calc(10px*var(--font-scale))] font-semibold text-foreground/80">
              {managed.short || "CG"}
            </span>
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="flex items-center gap-1 text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                <span className="max-w-40 truncate">{managed.name}</span>
                <LockSimple className="size-2.5 shrink-0 text-muted-foreground" />
              </span>
              <span className="font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
                {t("agents.managed")}
              </span>
            </span>
            <button
              type="button"
              onClick={() => void duplicate(managed)}
              disabled={busy}
              title={t("agents.duplicate")}
              aria-label={t("agents.duplicate")}
              className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
            >
              <Copy className="size-3" />
            </button>
          </div>
        ) : null}

        {editable.map((profile) => {
          const active = profile.id === draft?.id;
          return (
            <button
              key={profile.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setSelectedId(profile.id);
                setDraft(profile);
              }}
              className={cn(
                "flex items-center gap-2 rounded-lg border p-2 text-start transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                active
                  ? "border-foreground/20 bg-card shadow-xs"
                  : "border-transparent hover:bg-card/60",
              )}
            >
              <span
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-md font-mono text-[calc(10px*var(--font-scale))] font-semibold uppercase transition-colors",
                  active
                    ? "bg-foreground text-background"
                    : "bg-foreground/[0.06] text-foreground/70",
                )}
              >
                {profile.short || "AI"}
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="flex items-center gap-1">
                  <span className="max-w-40 truncate text-[calc(11px*var(--font-scale))] font-medium">
                    {profile.name}
                  </span>
                  {profile.builtin ? (
                    <LockSimple className="size-2.5 shrink-0 opacity-70" />
                  ) : null}
                </span>
                <span className="max-w-40 truncate font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
                  {profile.id}
                </span>
              </span>
            </button>
          );
        })}

          </div>

          <button
            type="button"
            onClick={() => void createProfile()}
            disabled={busy}
            className="mt-1.5 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border/70 text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-card/50 hover:text-foreground disabled:opacity-50"
          >
            <Plus weight="bold" className="size-3" />
            {t("agents.new")}
          </button>
        </aside>

        <div className="min-w-0 space-y-3">
        {draft ? (
          <>
            <div className="rounded-xl border border-border/60 bg-card/30 px-3.5 py-3">
              <div className="flex items-start gap-3">
                <span className="grid size-12 shrink-0 place-items-center rounded-xl border border-border/60 bg-background font-mono text-[calc(12px*var(--font-scale))] font-semibold uppercase text-foreground/80">
                  {draft.short || "AI"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={draft.name}
                      disabled={readOnly}
                      onChange={(event) => patch({ name: event.target.value })}
                      placeholder={t("agents.name")}
                      className="h-7 min-w-0 max-w-72 flex-1 rounded-md border border-transparent bg-transparent px-1 text-[calc(14px*var(--font-scale))] font-semibold text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 hover:border-border/60 focus:border-border focus:bg-background disabled:opacity-80"
                    />
                    <input
                      value={draft.short}
                      disabled={readOnly}
                      maxLength={3}
                      onChange={(event) => patch({ short: event.target.value })}
                      placeholder={t("agents.short")}
                      aria-label={t("agents.short")}
                      className="h-6 w-12 rounded-md border border-border/60 bg-background text-center font-mono text-[calc(10.5px*var(--font-scale))] uppercase text-foreground outline-none focus:border-ring disabled:opacity-70"
                    />
                    {draft.builtin ? (
                      <span className="flex items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-[calc(10px*var(--font-scale))] text-muted-foreground">
                        <LockSimple className="size-2.5" />
                        {t("agents.builtin")}
                      </span>
                    ) : null}
                  </div>
                  <input
                    value={draft.description}
                    disabled={readOnly}
                    onChange={(event) =>
                      patch({ description: event.target.value })
                    }
                    placeholder={t("agents.description")}
                    className="mt-0.5 h-6 w-full rounded-md border border-transparent bg-transparent px-1 text-[calc(10.5px*var(--font-scale))] text-muted-foreground outline-none transition-colors placeholder:text-muted-foreground/50 hover:border-border/60 focus:border-border focus:bg-background disabled:opacity-70"
                  />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void duplicate(draft)}
                    disabled={busy}
                    title={t("agents.duplicate")}
                    aria-label={t("agents.duplicate")}
                    className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    <Copy className="size-3.5" />
                  </button>
                  {!draft.builtin ? (
                    <button
                      type="button"
                      onClick={() => destroy(draft)}
                      disabled={busy}
                      title={t("agents.delete")}
                      aria-label={t("agents.delete")}
                      className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                    >
                      <Trash className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                <span className="flex items-center gap-1 rounded-full border border-border/50 bg-background/60 px-2 py-0.5">
                  <Robot className="size-2.5" />
                  {providerLabel}
                </span>
                <span
                  dir="ltr"
                  className="max-w-full truncate rounded-full border border-border/50 bg-background/60 px-2 py-0.5 font-mono"
                >
                  {modelLabel}
                </span>
                <span className="flex items-center gap-1 rounded-full border border-border/50 bg-background/60 px-2 py-0.5">
                  <Wrench className="size-2.5" />
                  {toolCount}
                </span>
                <span className="flex items-center gap-1 rounded-full border border-border/50 bg-background/60 px-2 py-0.5">
                  <ShieldCheck className="size-2.5" />
                  {permissionLabel}
                </span>
              </div>
            </div>

            {readOnly ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                <LockSimple className="size-3 shrink-0" />
                <span className="min-w-0 flex-1">{t("agents.readOnly")}</span>
                <button
                  type="button"
                  onClick={() => void duplicate(draft)}
                  disabled={busy}
                  className="flex h-6 items-center gap-1 rounded border border-border bg-card px-1.5 text-[calc(10px*var(--font-scale))] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <Copy className="size-2.5" />
                  {t("agents.duplicateEdit")}
                </button>
              </div>
            ) : null}

            <div
              role="tablist"
              aria-label={t("settings.tab.agents")}
              className="flex items-center gap-1 overflow-x-auto rounded-xl border border-border/60 bg-card/25 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {AGENT_TABS.map((entry) => {
                const active = tab === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(entry.id)}
                    className={cn(
                      "group flex h-9 shrink-0 items-center gap-2 rounded-lg px-2 text-[calc(10.5px*var(--font-scale))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      active
                        ? "bg-background text-foreground shadow-xs ring-1 ring-border/60"
                        : "text-muted-foreground hover:bg-card/60 hover:text-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-5 place-items-center rounded-md transition-colors",
                        active
                          ? "bg-foreground text-background"
                          : "bg-foreground/[0.05] text-muted-foreground group-hover:text-foreground",
                      )}
                    >
                      {entry.icon}
                    </span>
                    <span>{t(entry.labelKey)}</span>
                    {entry.id === "tools" ? (
                      <span
                        className={cn(
                          "rounded-md px-1 font-mono text-[calc(10px*var(--font-scale))] tabular-nums",
                          active
                            ? "bg-foreground/10 text-foreground"
                            : "bg-foreground/[0.05] text-muted-foreground",
                        )}
                      >
                        {toolCount}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div role="tabpanel" className="min-h-[320px]">
              {tab === "prompt" ? (
                <AgentPanel description={t("agents.promptHint")}>
                  <textarea
                    value={draft.systemPrompt}
                    disabled={readOnly}
                    onChange={(event) =>
                      patch({ systemPrompt: event.target.value })
                    }
                    rows={12}
                    dir="auto"
                    placeholder={t("agents.promptPlaceholder")}
                    className="w-full resize-y rounded-md border border-border bg-card px-2.5 py-2 font-mono text-[calc(10.5px*var(--font-scale))] leading-5 text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/30 disabled:opacity-70"
                  />

                  <div className="mt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground">
                        {t("agents.promptMode")}
                      </span>
                      <span className="shrink-0 font-mono text-[calc(10px*var(--font-scale))] tabular-nums text-muted-foreground/70">
                        {draft.systemPrompt.length.toLocaleString()}
                      </span>
                    </div>
                    <div className="mt-1.5 grid gap-1.5 sm:grid-cols-3">
                      {PROMPT_MODES.map((mode) => {
                        const active = draft.promptMode === mode.id;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            disabled={readOnly}
                            onClick={() => patch({ promptMode: mode.id })}
                            aria-pressed={active}
                            className={cn(
                              "flex flex-col gap-2 rounded-lg border p-2.5 text-start transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60",
                              active
                                ? "border-foreground/25 bg-card shadow-xs"
                                : "border-border/60 bg-card/30 hover:border-border hover:bg-card/60",
                            )}
                          >
                            <span className="flex items-center justify-between gap-2">
                              <span
                                className={cn(
                                  "grid size-6 place-items-center rounded-md transition-colors",
                                  active
                                    ? "bg-foreground text-background"
                                    : "bg-foreground/[0.06] text-muted-foreground",
                                )}
                              >
                                {mode.icon}
                              </span>
                              <span
                                className={cn(
                                  "grid size-4 place-items-center rounded-full border transition-colors",
                                  active
                                    ? "border-foreground bg-foreground text-background"
                                    : "border-border/70",
                                )}
                              >
                                {active ? (
                                  <Check weight="bold" className="size-2.5" />
                                ) : null}
                              </span>
                            </span>
                            <span>
                              <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                                {t(mode.labelKey)}
                              </span>
                              <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                                {t(mode.descKey)}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="mt-1.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground/80">
                      {t("agents.promptModeHint")}
                    </p>
                  </div>
                </AgentPanel>
              ) : null}

              {tab === "model" ? (
                <AgentPanel description={t("agents.modelHint")}>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Field label={t("agents.provider")}>
                      <select
                        value={draft.provider}
                        disabled={readOnly}
                        onChange={(event) =>
                          patch({ provider: event.target.value, model: "" })
                        }
                        className={cn(inputClass, "h-8")}
                      >
                        <option value="">{t("agents.providerDefault")}</option>
                        {providers.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t("agents.model")}>
                      <input
                        dir="ltr"
                        value={draft.model}
                        disabled={readOnly}
                        list="cersei-agent-model-options"
                        placeholder={t("agents.modelDefault")}
                        onChange={(event) => patch({ model: event.target.value })}
                        className={cn(inputClass, "h-8 font-mono")}
                      />
                    </Field>
                  </div>
                  <datalist id="cersei-agent-model-options">
                    {(
                      providers.find(
                        (entry) =>
                          entry.id === (draft.provider || defaultId) ||
                          entry.kind === (draft.provider || defaultId),
                      )?.models ?? []
                    ).map((model) => (
                      <option key={model} value={model} />
                    ))}
                  </datalist>
                </AgentPanel>
              ) : null}

              {tab === "tools" ? (
                <AgentPanel
                  description={t("agents.toolsHint", { count: toolCount })}
                >
                  <div className="grid gap-2.5 lg:grid-cols-2">
                    {AGENT_TOOL_GROUPS.map((group) => (
                      <div
                        key={group.id}
                        className="rounded-lg border border-border/50 bg-background/50 p-2.5"
                      >
                        <p className="mb-1 text-[calc(10.5px*var(--font-scale))] font-medium uppercase tracking-wide text-muted-foreground/70">
                          {t(`agent.toolGroup.${group.id}` as TKey)}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {group.tools.map((tool) => (
                            <CheckRow
                              key={tool}
                              checked={
                                hasWildcardTools || draft.tools.includes(tool)
                              }
                              onChange={() => toggleTool(tool)}
                              label={t(agentToolLabelKey(tool))}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </AgentPanel>
              ) : null}

              {tab === "extensions" ? (
                <div className="grid items-start gap-3 xl:grid-cols-2">
                  <AgentPanel
                    title={t("agents.mcpServers")}
                    description={t("agents.mcpServersHint")}
                  >
                    <ScopeToggle
                      value={draft.mcpMode}
                      onChange={(mode) => patch({ mcpMode: mode })}
                      disabled={readOnly}
                    />
                    {draft.mcpMode === "all" ? (
                      <p className="rounded-md border border-dashed border-border/80 bg-card/50 px-2.5 py-3 text-center text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                        {t("agents.allMcp")}
                      </p>
                    ) : servers.filter((server) => server.enabled).length ===
                      0 ? (
                      <p className="rounded-md border border-dashed border-border/80 bg-card/50 px-2.5 py-3 text-center text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                        {t("agents.noMcp")}
                      </p>
                    ) : (
                      <>
                        <div className="flex flex-wrap gap-1">
                          {servers
                            .filter((server) => server.enabled)
                            .map((server) => (
                              <CheckRow
                                key={server.id}
                                checked={draft.mcpServers.includes(server.name)}
                                onChange={() =>
                                  toggleName("mcpServers", server.name)
                                }
                                label={server.name}
                              />
                            ))}
                        </div>
                        {draft.mcpServers.length === 0 ? (
                          <p className="mt-1.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground/80">
                            {t("agents.noneMcp")}
                          </p>
                        ) : null}
                      </>
                    )}
                  </AgentPanel>

                  <AgentPanel
                    title={t("agents.skills")}
                    description={t("agents.skillsHint")}
                  >
                    <ScopeToggle
                      value={draft.skillsMode}
                      onChange={(mode) => patch({ skillsMode: mode })}
                      disabled={readOnly}
                    />
                    {draft.skillsMode === "all" ? (
                      <p className="rounded-md border border-dashed border-border/80 bg-card/50 px-2.5 py-3 text-center text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                        {t("agents.allSkills")}
                      </p>
                    ) : skills.length === 0 ? (
                      <p className="rounded-md border border-dashed border-border/80 bg-card/50 px-2.5 py-3 text-center text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                        {t("agents.noSkills")}
                      </p>
                    ) : (
                      <>
                        <div className="flex flex-wrap gap-1">
                          {skills.map((skill) => (
                            <CheckRow
                              key={`${skill.source}:${skill.path}`}
                              checked={draft.skills.includes(skill.name)}
                              onChange={() => toggleName("skills", skill.name)}
                              label={skill.name}
                            />
                          ))}
                        </div>
                        {draft.skills.length === 0 ? (
                          <p className="mt-1.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground/80">
                            {t("agents.noneSkills")}
                          </p>
                        ) : null}
                      </>
                    )}
                  </AgentPanel>
                </div>
              ) : null}

              {tab === "limits" ? (
                <AgentPanel description={t("agents.limitsHint")}>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <Field label={t("agents.maxTurns")}>
                      <input
                        type="number"
                        min={0}
                        max={500}
                        disabled={readOnly}
                        value={draft.maxTurns}
                        onChange={(event) =>
                          patch({
                            maxTurns: numberValue(
                              event.target.value,
                              draft.maxTurns,
                            ),
                          })
                        }
                        className={inputClass}
                      />
                    </Field>
                    <Field label={t("agents.maxTokens")}>
                      <input
                        type="number"
                        min={256}
                        max={500000}
                        step={1000}
                        disabled={readOnly}
                        value={draft.maxTokens}
                        onChange={(event) => {
                          const maxTokens = numberValue(
                            event.target.value,
                            draft.maxTokens,
                          );
                          // Anthropic rejects `budget_tokens >= max_tokens`, so
                          // re-derive the budget from the chosen level
                          // instead of saving a pair the provider refuses.
                          patch({
                            maxTokens,
                            thinkingBudget: thinkingBudgetForLevel(
                              draft.thinkingLevel,
                              maxTokens,
                            ),
                          });
                        }}
                        className={inputClass}
                      />
                    </Field>
                    <Field label={t("agents.temperature")}>
                      <input
                        type="number"
                        min={0}
                        max={2}
                        step={0.05}
                        disabled={readOnly}
                        value={draft.temperature}
                        onChange={(event) =>
                          patch({
                            temperature: numberValue(
                              event.target.value,
                              draft.temperature,
                            ),
                          })
                        }
                        className={inputClass}
                      />
                    </Field>
                    <Field label={t("agents.compactThreshold")}>
                      <input
                        type="number"
                        min={0.4}
                        max={0.98}
                        step={0.05}
                        disabled={readOnly}
                        value={draft.compactThreshold}
                        onChange={(event) =>
                          patch({
                            compactThreshold: numberValue(
                              event.target.value,
                              draft.compactThreshold,
                            ),
                          })
                        }
                        className={inputClass}
                      />
                    </Field>
                  </div>

                  <div className="mt-2">
                    <ToggleRow
                      checked={draft.autoCompact}
                      onChange={(checked) => patch({ autoCompact: checked })}
                      label={t("agents.autoCompact")}
                      description={t("agents.autoCompactHint")}
                    />
                  </div>

                  <div className="mt-2 space-y-2 rounded-md border border-border/70 bg-card p-2.5">
                    <div className="flex items-center gap-2">
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted/70 ring-1 ring-inset ring-border/60">
                        <Brain weight="regular" className="size-3.5" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                          {t("agents.thinkingLevel")}
                        </p>
                        <p className="text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
                          {t("agents.thinkingHint")}
                        </p>
                      </div>
                    </div>
                    <div
                      role="radiogroup"
                      aria-label={t("agents.thinkingLevel")}
                      className="grid grid-cols-2 gap-1.5 sm:grid-cols-5"
                    >
                      {THINKING_LEVEL_OPTIONS.map((entry) => {
                        const selected = draft.thinkingLevel === entry.id;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={readOnly}
                            onClick={() =>
                              patch({
                                thinkingLevel: entry.id,
                                thinkingBudget: thinkingBudgetForLevel(
                                  entry.id,
                                  draft.maxTokens,
                                ),
                              })
                            }
                            className={cn(
                              "rounded-md border px-2 py-1.5 text-start transition-colors disabled:opacity-70",
                              selected
                                ? "border-foreground/30 bg-muted/80"
                                : "border-border bg-background/60 hover:bg-muted/40",
                            )}
                          >
                            <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                              {t(entry.label)}
                            </span>
                            <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-3.5 text-muted-foreground/75">
                              {t(entry.hint)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {draft.thinkingLevel !== "off" &&
                    THINKING_LEVEL_BUDGETS[draft.thinkingLevel] >
                      thinkingBudgetForLevel(
                        draft.thinkingLevel,
                        draft.maxTokens,
                      ) ? (
                      <p className="font-mono text-[calc(10.5px*var(--font-scale))] leading-4 text-amber-600 dark:text-amber-400">
                        {t("agents.thinkingTooLarge")}
                      </p>
                    ) : null}
                  </div>
                </AgentPanel>
              ) : null}

              {tab === "permissions" ? (
                <AgentPanel description={t("agents.permissionsHint")}>
                  <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {PERMISSIONS.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() =>
                          patch({ permissionPolicy: entry.id })
                        }
                        aria-pressed={draft.permissionPolicy === entry.id}
                        className={cn(
                          "rounded-md border px-2.5 py-1.5 text-start transition-colors disabled:opacity-70",
                          draft.permissionPolicy === entry.id
                            ? "border-foreground/25 bg-muted/70"
                            : "border-border bg-card hover:bg-muted/40",
                        )}
                      >
                        <span className="block text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                          {t(entry.label)}
                        </span>
                        <span className="mt-0.5 block text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                          {t(entry.hint)}
                        </span>
                      </button>
                    ))}
                  </div>
                </AgentPanel>
              ) : null}

              {tab === "memory" ? (
                <AgentPanel description={t("memory.desc")}>
                  <MemorySettings
                    workspacePath={workspacePath}
                    backend={draft.memoryBackend}
                    onBackendChange={(memoryBackend) => patch({ memoryBackend })}
                    layers={draft.memoryLayers}
                    onLayersChange={(memoryLayers) => patch({ memoryLayers })}
                    disabled={readOnly}
                  />
                  <p className="mt-2 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
                    {t("agents.memorySession")}
                  </p>
                </AgentPanel>
              ) : null}
            </div>

            <div className="flex min-h-4 items-center justify-end gap-2 text-[calc(10px*var(--font-scale))] text-muted-foreground">
              {saveError || error ? (
                <span className="text-rose-600 dark:text-rose-400">
                  {saveError ?? error}
                </span>
              ) : readOnly ? (
                <span>{t("agents.builtinHint")}</span>
              ) : savedAt ? (
                <span>{t("agents.saved")}</span>
              ) : null}
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 bg-card/20 px-4 py-10 text-center">
            <span className="grid size-10 place-items-center rounded-xl bg-foreground/[0.05] text-muted-foreground">
              <UsersThree className="size-4.5" />
            </span>
            <p className="mt-2.5 max-w-sm text-[calc(11px*var(--font-scale))] leading-5 text-muted-foreground">
              {loading
                ? t("agents.loading")
                : managed
                  ? t("agents.managedEmpty")
                  : t("agents.empty")}
            </p>
          </div>
        )}
      </div>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("agents.delete")}
        description={
          pendingDelete
            ? t("agents.deleteConfirm", { name: pendingDelete.name })
            : undefined
        }
        confirmLabel={t("common.delete")}
        busy={busy}
        onConfirm={() => void confirmDestroy()}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
