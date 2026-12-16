import {
  ArrowsCounterClockwise,
  Brain,
  ChatCircleText,
  Gauge,
  Notebook,
  ShieldCheck,
  Wrench,
} from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import {
  AGENT_TOOL_COUNT,
  AGENT_TOOL_GROUPS,
  agentToolLabelKey,
  THINKING_LEVELS,
  thinkingBudgetForLevel,
  useAgentSettings,
  type PermissionPolicy,
  type ThinkingLevel,
} from "@/lib/agent-settings";
import {
  CheckRow,
  Field,
  PrimaryButton,
  SettingsSection,
  Toggle,
  inputClass,
} from "@/components/chat/settings/controls";
import { cn } from "@/lib/utils";
import { MemorySettings } from "@/components/chat/settings/MemorySettings";

const THINKING_LEVEL_LABELS: Record<ThinkingLevel, TKey> = {
  off: "agents.thinkingOff",
  low: "agents.thinkingLow",
  medium: "agents.thinkingMedium",
  high: "agents.thinkingHigh",
  max: "agents.thinkingMax",
};

const PERMISSIONS: { id: PermissionPolicy; label: TKey; hint: TKey }[] = [
  { id: "ask", label: "agent.perm.ask", hint: "agent.perm.askHint" },
  { id: "read-only", label: "agent.perm.readOnly", hint: "agent.perm.readOnlyHint" },
  { id: "allow-all", label: "agent.perm.allowAll", hint: "agent.perm.allowAllHint" },
  { id: "deny-all", label: "agent.perm.denyAll", hint: "agent.perm.denyAllHint" },
];

export function AgentSettings({ workspacePath = "" }: { workspacePath?: string }) {
  const { t } = useI18n();
  const { settings, update, toggleTool, toggleGroup, reset } = useAgentSettings();

  return (
    <div className="space-y-3">
      <SettingsSection
        icon={<Wrench className="size-4" />}
        title={t("agent.tools")}
        description={t("agent.toolsDesc")}
      >
        <div className="space-y-2">
          {AGENT_TOOL_GROUPS.map((group) => {
            const enabled = group.tools.filter((tool) =>
              settings.tools.includes(tool),
            ).length;
            const complete = enabled === group.tools.length;
            return (
              <div
                key={group.id}
                className="rounded-md border border-border/70 bg-card/60 p-2"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground">
                    {t(`agent.toolGroup.${group.id}` as TKey)}
                    <span className="ms-1 font-mono text-[calc(9.5px*var(--font-scale))] tabular-nums opacity-70">
                      {enabled}/{group.tools.length}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleGroup(group)}
                    className="rounded px-1 text-[calc(10px*var(--font-scale))] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {complete ? t("agent.toolGroupNone") : t("agent.toolGroupAll")}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {group.tools.map((tool) => (
                    <CheckRow
                      key={tool}
                      checked={settings.tools.includes(tool)}
                      onChange={() => toggleTool(tool)}
                      label={t(agentToolLabelKey(tool) as TKey)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
          {t("agent.toolsSelected", {
            count: settings.tools.length,
            total: AGENT_TOOL_COUNT,
          })}
        </p>
      </SettingsSection>

      <SettingsSection
        icon={<ShieldCheck className="size-4" />}
        title={t("agent.permissions")}
        description={t("agent.permissionsDesc")}
      >
        <div className="grid gap-1.5 sm:grid-cols-2">
          {PERMISSIONS.map((permission) => {
            const active = settings.permissionPolicy === permission.id;
            return (
              <button
                key={permission.id}
                type="button"
                onClick={() => update({ permissionPolicy: permission.id })}
                aria-pressed={active}
                className={cn(
                  "rounded-md border p-2.5 text-start transition-colors",
                  active
                    ? "border-foreground/25 bg-muted/70"
                    : "border-border bg-card hover:bg-muted/50",
                )}
              >
                <span className="flex items-center gap-1.5 text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      active ? "bg-emerald-500" : "bg-muted-foreground/40",
                    )}
                  />
                  {t(permission.label)}
                </span>
                <span className="mt-0.5 block text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground">
                  {t(permission.hint)}
                </span>
              </button>
            );
          })}
        </div>
      </SettingsSection>

      <SettingsSection
        icon={<Gauge className="size-4" />}
        title={t("agent.limits")}
        description={t("agent.limitsDesc")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("agent.maxTurns")} hint={t("agent.maxTurnsHint")}>
            <input
              type="number"
              min={0}
              max={500}
              value={settings.maxTurns}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value))
                  update({ maxTurns: Math.min(500, Math.max(0, value)) });
              }}
              className={cn(inputClass, "font-mono tabular-nums")}
            />
          </Field>

          <Field label={t("agent.maxTokens")} hint={t("agent.maxTokensHint")}>
            <input
              type="number"
              min={1000}
              max={500000}
              step={1000}
              value={settings.maxTokens}
              onChange={(event) => {
                const value = Number(event.target.value);
                if (Number.isFinite(value))
                  update({
                    maxTokens: Math.min(500_000, Math.max(1_000, value)),
                  });
              }}
              className={cn(inputClass, "font-mono tabular-nums")}
            />
          </Field>
        </div>

        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground">
              {t("agent.temperature")}
            </span>
            <span className="font-mono text-[calc(10.5px*var(--font-scale))] tabular-nums text-foreground">
              {settings.temperature.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={settings.temperature}
            onChange={(event) =>
              update({ temperature: Number(event.target.value) })
            }
            aria-label={t("agent.temperature")}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-border"
            style={{ accentColor: "var(--foreground)" }}
          />
          <p className="mt-1 text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
            {t("agent.temperatureHint")}
          </p>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label={t("agent.thinking")} hint={t("agent.thinkingHint")}>
            <div
              role="radiogroup"
              aria-label={t("agent.thinking")}
              className="grid grid-cols-5 gap-1"
            >
              {THINKING_LEVELS.map((level) => {
                const selected = settings.thinkingLevel === level;
                return (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() =>
                      update({
                        thinkingLevel: level,
                        thinkingBudget: thinkingBudgetForLevel(
                          level,
                          settings.maxTokens,
                        ),
                      })
                    }
                    className={cn(
                      "rounded-md border px-1.5 py-1.5 text-center text-[calc(10.5px*var(--font-scale))] font-medium transition-colors",
                      selected
                        ? "border-foreground/30 bg-muted/80 text-foreground"
                        : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                    )}
                  >
                    {t(THINKING_LEVEL_LABELS[level])}
                  </button>
                );
              })}
            </div>
          </Field>

          <div className="rounded-md border border-border/70 bg-card p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[calc(11px*var(--font-scale))] font-medium text-foreground">
                <Brain className="size-3.5 text-muted-foreground" />
                {t("agent.compact")}
              </span>
              <Toggle
                checked={settings.autoCompact}
                onChange={(autoCompact) => update({ autoCompact })}
                label={t("agent.compact")}
              />
            </div>
            <p className="mt-0.5 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground">
              {t("agent.compactDesc")}
            </p>
            {settings.autoCompact ? (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="range"
                  min={0.4}
                  max={0.95}
                  step={0.05}
                  value={settings.compactThreshold}
                  onChange={(event) =>
                    update({ compactThreshold: Number(event.target.value) })
                  }
                  aria-label={t("agent.compactThreshold")}
                  className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-border"
                  style={{ accentColor: "var(--foreground)" }}
                />
                <span className="w-9 shrink-0 text-end font-mono text-[calc(10px*var(--font-scale))] tabular-nums text-foreground">
                  {Math.round(settings.compactThreshold * 100)}%
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        icon={<Notebook className="size-4" />}
        title={t("memory.title")}
        description={t("memory.desc")}
      >
        <MemorySettings workspacePath={workspacePath} />
      </SettingsSection>

      <SettingsSection
        icon={<ChatCircleText className="size-4" />}
        title={t("agent.systemPrompt")}
        description={t("agent.systemPromptDesc")}
      >
        <textarea
          value={settings.systemPrompt}
          onChange={(event) => update({ systemPrompt: event.target.value })}
          placeholder={t("agent.systemPromptPlaceholder")}
          rows={4}
          className="w-full resize-y rounded-md border border-border bg-card px-2.5 py-2 text-[calc(11.5px*var(--font-scale))] leading-5 text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/30"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
            {t("agent.systemPromptHint")}
          </span>
          <PrimaryButton onClick={reset}>
            <ArrowsCounterClockwise className="size-3" />
            {t("settings.reset")}
          </PrimaryButton>
        </div>
      </SettingsSection>

      <SettingsSection
        icon={<Gauge className="size-4" />}
        title={t("agent.status")}
        description={t("agent.statusDesc")}
      >
        <p className="rounded-md border border-border/70 bg-card px-3 py-2 text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
          {t("agent.runtimePendingDesc")}
        </p>
      </SettingsSection>
    </div>
  );
}
