import {
  Check,
  CircleNotch,
  Prohibit,
  Robot,
  WebhooksLogo,
} from "@phosphor-icons/react";
import type { HookEntry } from "@/lib/agent-chat";
import { useI18n } from "@/lib/i18n";
import {
  PanelBody,
  PanelCard,
  PanelHeader,
} from "@/components/chat/PanelCard";

type SubAgentPanelProps = {
  agents: { id: string; prompt: string; running: boolean }[];
  open: boolean;
  onToggle: () => void;
};

/**
 * Child agents the runtime spawned. The footer only counts the live ones; the
 * panel keeps the whole list so a finished agent's prompt stays readable.
 */
export function SubAgentPanel({ agents, open, onToggle }: SubAgentPanelProps) {
  const { t } = useI18n();
  if (agents.length === 0) return null;
  const running = agents.filter((agent) => agent.running).length;

  return (
    <PanelCard accent={running > 0}>
      <PanelHeader
        icon={<Robot className="size-3.5" />}
        title={t("agent.subAgentsTitle")}
        meta={
          running > 0
            ? t("agent.subAgentsRunning", { running, total: agents.length })
            : t("agent.subAgentsDone", { total: agents.length })
        }
        open={open}
        onToggle={onToggle}
        label={t("agent.subAgentsTitle")}
      />
      <PanelBody open={open}>
        <ul className="px-2 py-1.5">
          {agents.map((agent) => (
            <li
              key={agent.id}
              className="flex min-h-8 items-start gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-foreground/[0.03]"
            >
              <span className="mt-px grid size-3.5 shrink-0 place-items-center">
                {agent.running ? (
                  <CircleNotch
                    weight="bold"
                    className="size-3 animate-spin text-foreground"
                    aria-label={t("agent.subAgentRunning")}
                  />
                ) : (
                  <Check
                    weight="bold"
                    className="size-3 text-muted-foreground/70"
                    aria-label={t("agent.subAgentDone")}
                  />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span
                    dir="ltr"
                    className="truncate font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground"
                  >
                    {agent.id}
                  </span>
                  <span className="shrink-0 text-[calc(9px*var(--font-scale))] text-muted-foreground/70">
                    {agent.running
                      ? t("agent.subAgentRunning")
                      : t("agent.subAgentDone")}
                  </span>
                </div>
                {agent.prompt ? (
                  <p className="line-clamp-2 text-[calc(10.5px*var(--font-scale))] leading-4 text-foreground/75">
                    {agent.prompt}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </PanelBody>
    </PanelCard>
  );
}

type HooksPanelProps = {
  hooks: HookEntry[];
  open: boolean;
  onToggle: () => void;
};

/** Every hook the runtime fired this session, newest last. */
export function HooksPanel({ hooks, open, onToggle }: HooksPanelProps) {
  const { t } = useI18n();
  if (hooks.length === 0) return null;
  const blocked = hooks.filter((entry) => entry.blocked).length;

  return (
    <PanelCard accent={blocked > 0}>
      <PanelHeader
        icon={<WebhooksLogo className="size-3.5" />}
        title={t("agent.hooksTitle")}
        meta={
          blocked > 0
            ? t("agent.hooksMetaBlocked", { total: hooks.length, blocked })
            : t("agent.hooksMeta", { total: hooks.length })
        }
        open={open}
        onToggle={onToggle}
        label={t("agent.hooksTitle")}
      />
      <PanelBody open={open}>
        <ul className="max-h-40 overflow-y-auto px-2 py-1.5">
          {hooks.map((entry) => (
            <li
              key={entry.id}
              className="flex min-h-8 items-center gap-2.5 rounded-lg px-2 py-1 transition-colors hover:bg-foreground/[0.03]"
            >
              {entry.blocked ? (
                <Prohibit
                  weight="bold"
                  className="size-3 shrink-0 text-destructive"
                />
              ) : (
                <Check
                  weight="bold"
                  className="size-3 shrink-0 text-muted-foreground/70"
                />
              )}
              <span dir="ltr" className="truncate font-mono text-[calc(9.5px*var(--font-scale))]">
                {entry.hook}
              </span>
              <span className="shrink-0 rounded-[5px] bg-foreground/[0.04] px-1.5 py-[3px] font-mono text-[calc(9px*var(--font-scale))] leading-none text-muted-foreground/70 dark:bg-foreground/[0.06]">
                {entry.event}
              </span>
              {entry.reason ? (
                <span className="min-w-0 flex-1 truncate text-[calc(9.5px*var(--font-scale))] text-destructive">
                  {entry.reason}
                </span>
              ) : null}
              <span className="ms-auto shrink-0 font-mono text-[calc(9px*var(--font-scale))] tabular-nums text-muted-foreground/60">
                {entry.time}
              </span>
            </li>
          ))}
        </ul>
      </PanelBody>
    </PanelCard>
  );
}
