import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowsCounterClockwise,
  CaretDown,
  CircleNotch,
  Gauge,
  ListChecks,
  MagicWand,
} from "@phosphor-icons/react";
import { ApprovalPanel } from "@/components/chat/ApprovalPanel";
import { AskUserPanel } from "@/components/chat/AskUserPanel";
import { ChangesDialog } from "@/components/chat/ChangesDialog";
import { HooksPanel, SubAgentPanel } from "@/components/chat/ActivityPanels";
import { Composer } from "@/components/chat/Composer";
import { MessageList } from "@/components/chat/Messages";
import { ProfileProposalPanel } from "@/components/chat/ProfileProposalPanel";
import { TasksPanel } from "@/components/chat/TasksPanel";
import { useAgentChat } from "@/lib/agent-chat";
import type { AgentAttachment } from "@/lib/agent";
import { listCheckpoints } from "@/lib/checkpoints";
import { formatNumber } from "@/lib/format";
import { clearChatStatus, setChatStatus } from "@/lib/chat-status";
import {
  duplicateProfile,
  profileToSettings,
  resolveProfile,
  useAgentProfiles,
} from "@/lib/agent-profiles";
import { useI18n, type TKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { usePreferences } from "@/lib/preferences";
import { useMcpServers, useSkills } from "@/lib/mcp";
import {
  fetchProviderModels,
  modelLooksCompatible,
  useProviders,
} from "@/lib/providers";

type AgentChatViewProps = {
  tabId: string;
  /** Saved runtime session this pane was opened from, when there is one. */
  sessionId?: string;
  workspacePath: string;
  agentId?: string;
  onAgentChange?: (id: string) => void;
  /** Power-saver: hides every panel except the transcript and the prompt. */
  minimal?: boolean;
  workspaces?: { id: string; name: string }[];
  activeWorkspaceId?: string;
  onWorkspaceChange?: (id: string) => void;
  onNewWorkspace?: () => void;
};

function UsageRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={strong ? "text-foreground/80" : "text-muted-foreground"}>
        {label}
      </span>
      <span
        className={cn(
          "tabular-nums",
          strong ? "font-semibold text-foreground" : "text-foreground/85",
        )}
      >
        {value}
      </span>
    </div>
  );
}

/**
 * Live chat pane backed by the Rust agent runtime. The simulated transcript in
 * `ChatView` is only used in the browser preview.
 */
export function AgentChatView({
  tabId,
  sessionId,
  workspacePath,
  agentId,
  onAgentChange,
  minimal = false,
  workspaces,
  activeWorkspaceId,
  onWorkspaceChange,
  onNewWorkspace,
}: AgentChatViewProps) {
  const { t, lang } = useI18n();
  const { providers, defaultId, updateProvider, setDefaultId } = useProviders();
  const { profiles, save } = useAgentProfiles();
  const { agentLanguage } = usePreferences();
  const { skills } = useSkills(workspacePath);
  const { servers } = useMcpServers();
  const [fixing, setFixing] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changeCount, setChangeCount] = useState(0);
  const [usageOpen, setUsageOpen] = useState(false);
  const usageRef = useRef<HTMLDivElement>(null);
  const [tasksOpen, setTasksOpen] = useState(true);
  const [questionOpen, setQuestionOpen] = useState(true);
  const [approvalOpen, setApprovalOpen] = useState(true);
  const [agentsOpen, setAgentsOpen] = useState(true);
  const [hooksOpen, setHooksOpen] = useState(false);
  const [fixError, setFixError] = useState<string | null>(null);
  const [proposalSaving, setProposalSaving] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);

  const profile = resolveProfile(profiles, agentId);
  const settings = useMemo(() => profileToSettings(profile), [profile]);

  const defaultProvider =
    providers.find((entry) => entry.id === defaultId) ?? providers[0];
  // A profile can pin its own provider and model. Built-ins cannot be saved,
  // so they keep using the global default; the composer picker edits that.
  const pinnedProvider = profile.provider
    ? (providers.find((entry) => entry.id === profile.provider) ??
      // Profiles saved before instance ids stored the kind instead.
      providers.find((entry) => entry.kind === profile.provider))
    : undefined;
  const provider = pinnedProvider ?? defaultProvider;
  const effectiveProvider = useMemo(
    () =>
      profile.model && profile.model !== provider.model
        ? { ...provider, model: profile.model }
        : provider,
    [profile.model, provider],
  );
  const language = agentLanguage === "auto" ? lang : agentLanguage;
  const hasKey = provider.apiKey.trim().length > 0;
  const modelProblem = !modelLooksCompatible(effectiveProvider);
  const profilesReady = profiles.length > 0;

  const chat = useAgentChat({
    paneId: tabId,
    sessionId,
    workspacePath,
    provider: effectiveProvider,
    settings,
    language,
    profileId: profile.id,
    profileName: profile.name,
  });

  const modelName = effectiveProvider.model || chat.modelName || provider.name;

  /** Persists a profile pin, or the global default for an immutable built-in. */
  const pinProvider = (id: string) => {
    if (profile.builtin) {
      setDefaultId(id);
      return;
    }
    void save({ ...profile, provider: id });
  };
  const pinModel = (model: string) => {
    if (profile.builtin) {
      updateProvider(provider.id, { model });
      return;
    }
    void save({ ...profile, model });
  };

  // Refresh the Changes badge when a turn finishes and after a restore.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void listCheckpoints(chat.sessionId).then((turns) => {
        if (cancelled) return;
        setChangeCount(
          turns.reduce((sum, turn) => sum + turn.files.length, 0),
        );
      });
    };
    load();
    window.addEventListener("cersei:files-changed", load);
    return () => {
      cancelled = true;
      window.removeEventListener("cersei:files-changed", load);
    };
  }, [chat.sessionId, chat.busy]);

  useEffect(() => {
    if (!usageOpen) return;
    const close = (event: MouseEvent) => {
      if (!usageRef.current?.contains(event.target as Node)) {
        setUsageOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setUsageOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [usageOpen]);

  const modelOptions = useMemo(() => {
    const names = provider.models.length > 0 ? provider.models : [modelName];
    const list = names.filter(Boolean);
    if (modelName && !list.includes(modelName)) list.unshift(modelName);
    return list.map((name) => ({
      id: name,
      name,
      provider: provider.name,
    }));
  }, [modelName, provider.models, provider.name]);

  const providerOptions = useMemo(
    () =>
      providers.map((entry) => ({
        id: entry.id,
        name: entry.name,
        current: entry.id === provider.id,
      })),
    [provider.id, providers],
  );

  useEffect(() => {
    setChatStatus(tabId, {
      agent: profile.name,
      model: modelName,
      provider: provider.name,
      busy: chat.busy,
    });
    return () => clearChatStatus(tabId);
  }, [tabId, modelName, provider.name, chat.busy, profile.name]);

  const approveProposal = async () => {
    if (!chat.proposal) return;
    setProposalSaving(true);
    setProposalError(null);
    try {
      const target =
        chat.proposal.action === "builtin"
          ? duplicateProfile(profiles, chat.proposal.profile)
          : chat.proposal.profile;
      await save(target);
      chat.dismissProposal();
      if (!agentId) onAgentChange?.(target.id);
    } catch (error) {
      setProposalError(error instanceof Error ? error.message : String(error));
    } finally {
      setProposalSaving(false);
    }
  };

  /** Fetches the provider catalogue (if needed) and selects a usable model. */
  const fixModel = async () => {
    setFixing(true);
    setFixError(null);
    try {
      const catalogue = provider.models.length
        ? { models: provider.models, freeModels: provider.freeModels }
        : await fetchProviderModels(provider);
      const next = catalogue.models.find((model) =>
        modelLooksCompatible(provider, model),
      );
      if (!next) {
        setFixError(t("agent.noModels", { provider: provider.name }));
        return;
      }
      updateProvider(provider.id, {
        models: catalogue.models,
        freeModels: catalogue.freeModels,
      });
      pinModel(next);
    } catch (error) {
      setFixError(error instanceof Error ? error.message : String(error));
    } finally {
      setFixing(false);
    }
  };

  /** Lets the shell name the tab from the first message, before work starts. */
  const announceFirstMessage = (text: string) => {
    if (chat.messages.some((message) => message.kind === "user")) return;
    window.dispatchEvent(
      new CustomEvent("cersei:chat-first-message", {
        detail: { paneId: tabId, text },
      }),
    );
  };

  const handleSuggestion = (key: TKey) => {
    if (!hasKey || modelProblem || !profilesReady) return;
    announceFirstMessage(t(key));
    void chat.send(t(key));
  };

  const handleSend = (text: string, attachments?: AgentAttachment[]) => {
    if (!hasKey || modelProblem || !profilesReady) return;
    announceFirstMessage(text);
    void chat.send(text, attachments);
  };

  const stopNotice: TKey | null =
    chat.stopReason === "max_tokens"
      ? "agent.stop.maxTokens"
      : chat.stopReason === "content_filter"
        ? "agent.stop.contentFilter"
        : chat.stopReason === "stop_sequence"
          ? "agent.stop.stopSequence"
          : null;

  const runningSubagents = chat.subagents.filter((agent) => agent.running).length;
  const contextPct = chat.context ? Math.round(chat.context.pct) : 0;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <MessageList
        messages={chat.messages}
        agentLabel={profile.name}
        modelLabel={modelName}
        paneId={tabId}
        busy={chat.busy}
        status={chat.status}
        imageProgress={chat.imageProgress}
        onSuggestion={handleSuggestion}
        onRegenerate={() => chat.regenerate()}
      />

      <div
        className={cn(
          "relative z-10 shrink-0",
          minimal ? "px-2 pb-1 pt-0" : "px-4 pb-3 pt-2 sm:px-6",
        )}
      >
        <div className="pointer-events-none absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-background/0 to-background" />
        <div className={cn("relative mx-auto w-full", minimal ? "" : "max-w-[880px]")}>
          {!minimal && (chat.subagents.length > 0 || chat.hooks.length > 0) ? (
            <div className="mb-2 space-y-1.5">
              {chat.subagents.length > 0 ? (
                <SubAgentPanel
                  agents={chat.subagents}
                  open={agentsOpen}
                  onToggle={() => setAgentsOpen((current) => !current)}
                />
              ) : null}
              {chat.hooks.length > 0 ? (
                <HooksPanel
                  hooks={chat.hooks}
                  open={hooksOpen}
                  onToggle={() => setHooksOpen((current) => !current)}
                />
              ) : null}
            </div>
          ) : null}

          {chat.tasks.length > 0 &&
          (chat.busy || chat.tasks.some((task) => task.status !== "done")) ? (
            <div className={minimal ? "mb-1" : "mb-2"}>
              <TasksPanel
                tasks={chat.tasks}
                open={tasksOpen}
                onToggle={() => setTasksOpen((current) => !current)}
              />
            </div>
          ) : null}

          {chat.question ? (
            <div className={minimal ? "mb-1" : "mb-2"}>
              <AskUserPanel
                key={chat.question.requestId}
                questions={chat.question.questions}
                open={questionOpen}
                onToggle={() => setQuestionOpen((current) => !current)}
                onAnswer={chat.answerQuestion}
                onSkip={() => chat.answerQuestion("")}
              />
            </div>
          ) : null}

          {!hasKey ? (
            <div className="mb-2 rounded-xl bg-background/55 px-3.5 py-2.5 text-[calc(11.5px*var(--font-scale))] leading-5 text-foreground/80 ring-1 ring-inset ring-border/60">
              {t("agent.noKey", { provider: provider.name })}
            </div>
          ) : null}

          {chat.canRetry && hasKey && !modelProblem ? (
            <div className="mb-2 flex items-center gap-2 rounded-xl bg-background/55 px-3.5 py-2 ring-1 ring-inset ring-border/60">
              <span className="min-w-0 flex-1 truncate text-[calc(11px*var(--font-scale))] text-foreground/85">
                {t("agent.retryHint")}
              </span>
              <button
                type="button"
                onClick={chat.retry}
                className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[calc(10.5px*var(--font-scale))] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ArrowClockwise className="size-3" />
                {t("agent.retry")}
              </button>
            </div>
          ) : null}

          {hasKey && modelProblem ? (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-background/55 px-3.5 py-2 ring-1 ring-inset ring-border/60">
              <span className="min-w-0 flex-1 text-[calc(11px*var(--font-scale))] leading-5 text-foreground/85">
                {provider.model.trim()
                  ? t("agent.modelMismatch", {
                      model: provider.model,
                      provider: provider.name,
                    })
                  : t("agent.modelMissing", { provider: provider.name })}
              </span>
              <button
                type="button"
                onClick={() => void fixModel()}
                disabled={fixing}
                className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[calc(10.5px*var(--font-scale))] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
              >
                {fixing ? (
                  <CircleNotch className="size-3 animate-spin" />
                ) : (
                  <MagicWand className="size-3" />
                )}
                {t("agent.fixModel")}
              </button>
            </div>
          ) : null}

          {fixError ? (
            <p className="mb-2 px-1 font-mono text-[calc(10px*var(--font-scale))] leading-4 text-destructive">
              {fixError}
            </p>
          ) : null}

          {!minimal && chat.planMode && chat.planReady && !chat.busy ? (
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-border/70 bg-card/70 px-2.5 py-1.5">
              <span className="grid size-4 shrink-0 place-items-center rounded-[3px] bg-foreground text-background">
                <ListChecks className="size-2.5" />
              </span>
              <span className="min-w-0 flex-1 truncate text-[calc(11px*var(--font-scale))] text-foreground/80">
                {t("plan.ready")}
              </span>
              <button
                type="button"
                onClick={chat.approvePlan}
                className="h-7 shrink-0 rounded-md bg-foreground px-2.5 text-[calc(10.5px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {t("plan.approve")}
              </button>
              <button
                type="button"
                onClick={chat.cancelPlan}
                className="h-7 shrink-0 rounded-md px-2 text-[calc(10.5px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {t("plan.cancel")}
              </button>
            </div>
          ) : null}

          <div
            className={cn(
              minimal
                ? "overflow-visible"
                : "composer-shell overflow-visible rounded-2xl bg-gradient-to-b from-card to-card/85 shadow-[0_1px_2px_rgba(0,0,0,0.03),0_18px_44px_-24px_rgba(0,0,0,0.28)] ring-1 ring-inset ring-border/70 backdrop-blur-xl dark:to-card/90 dark:shadow-[0_1px_2px_rgba(0,0,0,0.4),0_26px_60px_-28px_rgba(0,0,0,0.8)] dark:ring-white/[0.06]",
            )}
          >
            {chat.proposal ? (
              <div className="px-2 pt-2">
                <ProfileProposalPanel
                  proposal={chat.proposal}
                  saving={proposalSaving}
                  error={proposalError}
                  onApprove={() => void approveProposal()}
                  onReject={() => {
                    setProposalError(null);
                    chat.dismissProposal();
                  }}
                />
              </div>
            ) : null}

            {chat.approval ? (
              <div className="px-2 pt-2 pb-2">
                {chat.approvals.length > 1 ? (
                  <p className="pb-1 ps-1 text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground">
                    {t("agent.approvalsWaiting", {
                      count: chat.approvals.length - 1,
                    })}
                  </p>
                ) : null}
                <ApprovalPanel
                  approval={chat.approval}
                  open={approvalOpen}
                  onToggle={() => setApprovalOpen((current) => !current)}
                  onAllow={chat.allow}
                  onAllowAll={chat.allowSession}
                  onCancel={chat.deny}
                />
              </div>
            ) : null}

            <Composer
              agentId={profile.id}
              modelId={modelName}
              busy={chat.busy}
              disabled={!hasKey || modelProblem || !profilesReady}
              minimal={minimal}
              fixedModel={{ name: modelName, provider: provider.name }}
              agentOptions={profiles.map((entry) => ({
                id: entry.id,
                label: entry.name,
                description: entry.description,
                short: entry.short,
              }))}
              modelOptions={modelOptions}
              providerOptions={providerOptions}
              skillOptions={skills.map((skill) => skill.name)}
              mcpOptions={servers
                .filter((server) => server.enabled)
                .map((server) => server.name)}
              workspaceOptions={(workspaces ?? []).map((workspace) => ({
                id: workspace.id,
                name: workspace.name,
                current: workspace.id === activeWorkspaceId,
              }))}
              onProviderChange={(id) => pinProvider(id)}
              onModelChange={(id) => pinModel(id)}
              onWorkspaceChange={onWorkspaceChange}
              onNewWorkspace={onNewWorkspace}
              onOpenSettings={() =>
                window.dispatchEvent(new Event("cersei:open-settings"))
              }
              draftKey={tabId}
              onAgentChange={onAgentChange}
              onSend={handleSend}
              onStop={chat.stop}
              planMode={chat.planMode}
              onTogglePlanMode={chat.togglePlanMode}
            />
          </div>

          {!minimal &&
          (chat.usage ||
            stopNotice ||
            chat.turn > 0 ||
            (chat.context && chat.context.state !== "normal") ||
            chat.compacting ||
            changeCount > 0 ||
            runningSubagents > 0) ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70">
              {changeCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setChangesOpen(true)}
                  title={t("changes.desc")}
                  className="flex items-center gap-1 rounded border border-border/70 bg-background/60 px-1.5 py-px text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <ArrowsCounterClockwise className="size-2.5" />
                  {t("changes.button")}
                  <span className="text-foreground/70">{changeCount}</span>
                </button>
              ) : null}
              {chat.usage || chat.turn > 0 ? (
                <div className="relative" ref={usageRef}>
                  <button
                    type="button"
                    onClick={() => setUsageOpen((current) => !current)}
                    aria-expanded={usageOpen}
                    aria-haspopup="dialog"
                    title={t("agent.usageTitle")}
                    aria-label={t("agent.usageTitle")}
                    className={cn(
                      "flex items-center gap-1 rounded border px-1.5 py-px font-mono transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      usageOpen
                        ? "border-ring/60 bg-muted text-foreground"
                        : "border-border/70 bg-background/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Gauge className="size-2.5" />
                    {chat.usage
                      ? formatNumber(chat.usage.totalTokens)
                      : t("agent.turn", { turn: formatNumber(chat.turn) })}
                    <CaretDown
                      weight="bold"
                      className={cn(
                        "size-2 transition-transform",
                        usageOpen ? "rotate-180" : "rotate-0",
                      )}
                    />
                  </button>

                  {usageOpen ? (
                    <div
                      role="dialog"
                      aria-label={t("agent.usageTitle")}
                      className="absolute bottom-full start-0 z-30 mb-1.5 w-60 rounded-lg border border-border/80 bg-popover p-2.5 font-mono text-[calc(9.5px*var(--font-scale))] text-popover-foreground shadow-lg"
                    >
                      <div className="mb-1.5 text-[calc(9px*var(--font-scale))] font-semibold uppercase tracking-wider text-muted-foreground">
                        {t("agent.usageTitle")}
                      </div>
                      {chat.usage ? (
                        <div className="space-y-1">
                          <UsageRow
                            label={t("agent.usageInput")}
                            value={formatNumber(chat.usage.inputTokens)}
                          />
                          <UsageRow
                            label={t("agent.usageOutput")}
                            value={formatNumber(chat.usage.outputTokens)}
                          />
                          <div className="my-1 h-px bg-border/70" />
                          <UsageRow
                            label={t("agent.usageTotal")}
                            value={formatNumber(chat.usage.totalTokens)}
                            strong
                          />
                          {typeof chat.usage.costUsd === "number" &&
                          chat.usage.costUsd > 0 ? (
                            <UsageRow
                              label={t("agent.usageCost")}
                              value={t("agent.cost", {
                                cost: chat.usage.costUsd.toFixed(4),
                              })}
                            />
                          ) : null}
                        </div>
                      ) : null}
                      <div className="mt-1.5 space-y-1 border-t border-border/60 pt-1.5">
                        <UsageRow
                          label={t("agent.usageTurns")}
                          value={formatNumber(chat.turn)}
                        />
                        {chat.context ? (
                          <UsageRow
                            label={t("agent.usageContext")}
                            value={`${contextPct}%`}
                          />
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {stopNotice ? (
                <span className="text-muted-foreground">
                  {t(stopNotice)}
                </span>
              ) : null}
              {chat.context && chat.context.state !== "normal" ? (
                <span
                  className={
                    chat.context.state === "critical"
                      ? "text-destructive"
                      : "text-muted-foreground"
                  }
                >
                  {t(
                    chat.context.state === "critical"
                      ? "agent.context.critical"
                      : "agent.context.warning",
                    { pct: contextPct },
                  )}
                </span>
              ) : null}
              {chat.compacting ? (
                <span className="flex items-center gap-1 text-muted-foreground">
                  <CircleNotch className="size-2.5 animate-spin" />
                  {t("agent.compacting")}
                </span>
              ) : null}
              {runningSubagents > 0 ? (
                <span>{t("agent.subAgents", { count: runningSubagents })}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <ChangesDialog
        open={changesOpen}
        sessionId={chat.sessionId}
        onClose={() => setChangesOpen(false)}
        onRestored={() => {
          window.dispatchEvent(new Event("cersei:files-changed"));
        }}
      />
    </div>
  );
}
