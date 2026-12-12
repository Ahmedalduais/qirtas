import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Brain,
  ChatText,
  Copy,
  Gauge,
  LockSimple,
  Plus,
  PuzzlePiece,
  ShieldCheck,
  Trash,
  UsersThree,
  Wrench,
} from "@phosphor-icons/react";
import {
  AGENT_TOOL_GROUPS,
  agentToolLabelKey,
  type AgentScope,
  type PermissionPolicy,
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
  ToggleRow,
  inputClass,
} from "@/components/chat/settings/controls";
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
    icon: <Gauge weight="regular" className="size-3.5" />,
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
    <section className="rounded-lg border border-border/80 bg-background/60 p-3.5">
      {title ? (
        <h3 className="mb-0.5 text-[calc(12px*var(--font-scale))] font-semibold leading-5">
          {title}
        </h3>
      ) : null}
      <p className="text-[calc(11px*var(--font-scale))] leading-5 text-muted-foreground">
        {description}
      </p>
      <div className="mt-3">{children}</div>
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
    <div className="mb-2 inline-flex rounded-md border border-border bg-card p-0.5">
      {(["all", "selected"] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          onClick={() => onChange(mode)}
          aria-pressed={value === mode}
          className={cn(
            "rounded px-2 py-0.5 text-[calc(10px*var(--font-scale))] font-medium transition-colors disabled:opacity-60",
            value === mode
              ? "bg-muted text-foreground"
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

  const destroy = async (profile: AgentProfile) => {
    if (profile.builtin) return;
    if (!window.confirm(t("agents.deleteConfirm", { name: profile.name }))) {
      return;
    }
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

  const toolCount = useMemo(
    () => draft?.tools.length ?? 0,
    [draft?.tools.length],
  );

  return (
    <div className="flex min-h-[420px] gap-3">
      <aside className="w-44 shrink-0">
        <div className="mb-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void createProfile()}
            disabled={busy}
            className="flex h-7 flex-1 items-center justify-center gap-1 rounded-md border border-border bg-card text-[calc(10.5px*var(--font-scale))] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
          >
            <Plus weight="bold" className="size-3" />
            {t("agents.new")}
          </button>
          <button
            type="button"
            onClick={() => draft && void duplicate(draft)}
            disabled={busy || !draft}
            title={t("agents.duplicate")}
            aria-label={t("agents.duplicate")}
            className="grid size-7 place-items-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <Copy className="size-3" />
          </button>
        </div>

        <div className="space-y-1">
          {managed ? (
            <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-2 py-1.5">
              <span className="grid size-6 shrink-0 place-items-center rounded border border-border bg-card font-mono text-[calc(9px*var(--font-scale))] font-semibold text-foreground/80">
                {managed.short || "CG"}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1">
                  <span className="truncate text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                    {managed.name}
                  </span>
                  <LockSimple className="size-2.5 shrink-0 text-muted-foreground" />
                </span>
                <span className="block truncate text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                  {t("agents.managed")}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void duplicate(managed)}
                disabled={busy}
                title={t("agents.duplicate")}
                aria-label={t("agents.duplicate")}
                className="grid size-6 shrink-0 place-items-center rounded border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <Copy className="size-2.5" />
              </button>
            </div>
          ) : null}

          {editable.map((profile) => (
            <button
              key={profile.id}
              type="button"
              onClick={() => {
                setSelectedId(profile.id);
                setDraft(profile);
              }}
              className={cn(
                "flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-start transition-colors",
                profile.id === draft?.id
                  ? "border-foreground/20 bg-muted/70"
                  : "border-transparent hover:bg-muted/40",
              )}
            >
              <span className="grid size-6 shrink-0 place-items-center rounded border border-border bg-card font-mono text-[calc(9px*var(--font-scale))] font-semibold text-foreground/80">
                {profile.short || "AI"}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1">
                  <span className="truncate text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                    {profile.name}
                  </span>
                  {profile.builtin ? (
                    <LockSimple className="size-2.5 shrink-0 text-muted-foreground" />
                  ) : null}
                </span>
                <span className="block truncate text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                  {profile.id}
                </span>
              </span>
            </button>
          ))}
        </div>

        {editable.length === 0 && !managed && !loading ? (
          <p className="mt-2 px-1 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
            {t("agents.empty")}
          </p>
        ) : null}
      </aside>

      <div className="min-w-0 flex-1 space-y-3">
        {draft ? (
          <>
            <div className="flex items-start gap-2">
              <span className="mt-px grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-background text-muted-foreground">
                <UsersThree className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    value={draft.name}
                    disabled={readOnly}
                    onChange={(event) => patch({ name: event.target.value })}
                    placeholder={t("agents.name")}
                    className={cn(inputClass, "h-8 max-w-56 font-medium")}
                  />
                  <input
                    value={draft.short}
                    disabled={readOnly}
                    maxLength={3}
                    onChange={(event) => patch({ short: event.target.value })}
                    placeholder={t("agents.short")}
                    aria-label={t("agents.short")}
                    className={cn(inputClass, "h-8 w-14 text-center font-mono uppercase")}
                  />
                  {draft.builtin ? (
                    <span className="flex items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                      <LockSimple className="size-2.5" />
                      {t("agents.builtin")}
                    </span>
                  ) : null}
                </div>
                <input
                  value={draft.description}
                  disabled={readOnly}
                  onChange={(event) => patch({ description: event.target.value })}
                  placeholder={t("agents.description")}
                  className={cn(inputClass, "mt-1.5 h-7 text-[calc(10.5px*var(--font-scale))]")}
                />
              </div>
              {!draft.builtin ? (
                <button
                  type="button"
                  onClick={() => void destroy(draft)}
                  disabled={busy}
                  title={t("agents.delete")}
                  aria-label={t("agents.delete")}
                  className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                >
                  <Trash className="size-3" />
                </button>
              ) : null}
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
              className="flex items-center gap-1 overflow-x-auto rounded-lg border border-border/70 bg-card/50 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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
                      "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      active
                        ? "bg-foreground/10 text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    {entry.icon}
                    <span>{t(entry.labelKey)}</span>
                    {entry.id === "tools" ? (
                      <span className="rounded border border-border/70 px-1 font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground">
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

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground">
                      {t("agents.promptMode")}
                    </span>
                    {(["merge", "append", "replace"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={readOnly}
                        onClick={() => patch({ promptMode: mode })}
                        aria-pressed={draft.promptMode === mode}
                        className={cn(
                          "rounded border px-2 py-0.5 text-[calc(10px*var(--font-scale))] font-medium transition-colors disabled:opacity-60",
                          draft.promptMode === mode
                            ? "border-foreground/20 bg-muted text-foreground"
                            : "border-border bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {t(
                          mode === "merge"
                            ? "agents.promptModeMerge"
                            : mode === "append"
                              ? "agents.promptModeAppend"
                              : "agents.promptModeReplace",
                        )}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[calc(9.5px*var(--font-scale))] leading-4 text-muted-foreground/80">
                    {t("agents.promptModeHint")}
                  </p>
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
                          <option key={entry.id} value={entry.kind}>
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
                        (entry) => entry.kind === (draft.provider || defaultId),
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
                  <div className="space-y-2.5">
                    {AGENT_TOOL_GROUPS.map((group) => (
                      <div key={group.id}>
                        <p className="mb-1 text-[calc(9.5px*var(--font-scale))] font-medium uppercase tracking-wide text-muted-foreground/70">
                          {t(`agent.toolGroup.${group.id}` as TKey)}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {group.tools.map((tool) => (
                            <CheckRow
                              key={tool}
                              checked={draft.tools.includes(tool)}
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
                <div className="space-y-3">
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
                          <p className="mt-1.5 text-[calc(9.5px*var(--font-scale))] text-muted-foreground/80">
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
                          <p className="mt-1.5 text-[calc(9.5px*var(--font-scale))] text-muted-foreground/80">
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
                          // lower the thinking budget with the output limit
                          // instead of saving a pair the provider will refuse.
                          const overlaps =
                            draft.thinkingBudget > 0 &&
                            draft.thinkingBudget >= maxTokens;
                          patch({
                            maxTokens,
                            ...(overlaps
                              ? {
                                  thinkingBudget:
                                    maxTokens > 2_048 ? maxTokens - 1_024 : 0,
                                }
                              : {}),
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
                    <ToggleRow
                      checked={draft.thinkingBudget > 0}
                      onChange={(checked) =>
                        patch({
                          thinkingBudget: checked
                            ? draft.thinkingBudget > 0
                              ? draft.thinkingBudget
                              : 8192
                            : 0,
                        })
                      }
                      label={t("agents.thinking")}
                      description={t("agents.thinkingHint")}
                    />
                    <Field label={t("agents.thinkingBudget")}>
                      <input
                        type="number"
                        min={1024}
                        max={Math.max(
                          1024,
                          Math.min(64_000, draft.maxTokens - 1024),
                        )}
                        step={512}
                        disabled={readOnly || draft.thinkingBudget <= 0}
                        value={draft.thinkingBudget > 0 ? draft.thinkingBudget : 8192}
                        onChange={(event) => {
                          const ceiling = Math.max(
                            1024,
                            Math.min(64_000, draft.maxTokens - 1024),
                          );
                          patch({
                            thinkingBudget: Math.min(
                              ceiling,
                              Math.max(1024, numberValue(event.target.value, 8192)),
                            ),
                          });
                        }}
                        className={inputClass}
                      />
                      {draft.thinkingBudget > 0 &&
                      draft.thinkingBudget >= draft.maxTokens ? (
                        <p className="mt-1 font-mono text-[calc(9.5px*var(--font-scale))] leading-4 text-amber-600 dark:text-amber-400">
                          {t("agents.thinkingTooLarge")}
                        </p>
                      ) : null}
                    </Field>
                  </div>
                </AgentPanel>
              ) : null}

              {tab === "permissions" ? (
                <AgentPanel description={t("agents.permissionsHint")}>
                  <div className="grid gap-1.5 sm:grid-cols-2">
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
                        <span className="mt-0.5 block text-[calc(9.5px*var(--font-scale))] leading-4 text-muted-foreground">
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
                  <p className="mt-2 text-[calc(9px*var(--font-scale))] leading-4 text-muted-foreground/80">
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
          <p className="text-[calc(11px*var(--font-scale))] text-muted-foreground">
            {loading
              ? t("agents.loading")
              : managed
                ? t("agents.managedEmpty")
                : t("agents.empty")}
          </p>
        )}
      </div>
    </div>
  );
}
