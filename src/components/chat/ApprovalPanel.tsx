import { CaretDown, ShieldCheck, WarningOctagon } from "@phosphor-icons/react";
import { findAgent, type ApprovalRequest } from "@/lib/chat-data";
import { useI18n, type TKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Collapse } from "@/components/ui/collapse";
import { PanelCard, PanelIcon } from "@/components/chat/PanelCard";

type ApprovalPanelProps = {
  approval: ApprovalRequest;
  open: boolean;
  onToggle: () => void;
  onAllow: () => void;
  onAllowAll: () => void;
  onCancel: () => void;
};

/**
 * Risk wording for the runtime's permission level. Only `dangerous` and
 * `forbidden` get the warning icon; the row itself stays a light inline strip
 * so an approval never looks like a separate dialog.
 */
const RISK: Record<
  string,
  { key: TKey; tone: string; icon: "shield" | "warning" }
> = {
  none: { key: "approval.risk.none", tone: "text-muted-foreground", icon: "shield" },
  "read-only": {
    key: "approval.risk.readOnly",
    tone: "text-muted-foreground",
    icon: "shield",
  },
  write: {
    key: "approval.risk.write",
    tone: "text-foreground/70",
    icon: "shield",
  },
  execute: {
    key: "approval.risk.execute",
    tone: "text-foreground/70",
    icon: "shield",
  },
  dangerous: {
    key: "approval.risk.dangerous",
    tone: "text-destructive",
    icon: "warning",
  },
  forbidden: {
    key: "approval.risk.forbidden",
    tone: "text-destructive",
    icon: "warning",
  },
};

export function ApprovalPanel({
  approval,
  open,
  onToggle,
  onAllow,
  onAllowAll,
  onCancel,
}: ApprovalPanelProps) {
  const { t } = useI18n();
  const agent = findAgent(approval.agentId);
  const risk = approval.level ? RISK[approval.level] : undefined;
  const dangerous = risk?.icon === "warning";

  return (
    <PanelCard inline animate={false} accent>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-2.5 py-2">
        <PanelIcon tone={dangerous ? "danger" : "default"}>
          {dangerous ? (
            <WarningOctagon weight="fill" className="size-3.5" />
          ) : (
            <ShieldCheck weight="fill" className="size-3.5" />
          )}
        </PanelIcon>

        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          title={open ? t("approval.hide") : t("approval.show")}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
            {t("approval.needs")}
          </span>
          {approval.toolName ? (
            <span
              dir="ltr"
              className="font-mono text-[calc(9.5px*var(--font-scale))] text-foreground/70"
            >
              {approval.toolName}
            </span>
          ) : null}
          {risk ? (
            <span
              className={cn(
                "rounded-md bg-foreground/[0.045] px-1.5 py-0.5 text-[calc(9px*var(--font-scale))] font-medium",
                risk.tone,
              )}
              title={t("approval.level", { level: approval.level ?? "" })}
            >
              {t(risk.key)}
            </span>
          ) : null}
          <span className="hidden text-[calc(9px*var(--font-scale))] text-muted-foreground/60 sm:inline">
            {t(agent.nameKey)}
          </span>
          <CaretDown
            weight="bold"
            className={cn(
              "ms-auto size-2.5 shrink-0 text-muted-foreground/50 transition-transform",
              open && "rotate-180",
            )}
          />
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onCancel}
            className="flex h-7 items-center rounded-md px-2 text-[calc(10.5px*var(--font-scale))] text-muted-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          >
            {t("approval.cancel")}
          </button>
          <button
            type="button"
            onClick={onAllow}
            title={t("approval.allowHint")}
            className="flex h-7 items-center rounded-md bg-foreground/[0.06] px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] dark:bg-foreground/[0.09] dark:hover:bg-foreground/[0.13]"
          >
            {t("approval.allow")}
          </button>
          <button
            type="button"
            onClick={onAllowAll}
            title={t("approval.allowSessionHint")}
            className="flex h-7 items-center rounded-md bg-foreground px-2.5 text-[calc(10.5px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {t("approval.allowAll")}
          </button>
        </div>
      </div>

      <Collapse open={open}>
        <code
          dir="ltr"
          className="mx-2.5 mb-2 block truncate rounded-md bg-foreground/[0.035] px-2 py-1 font-mono text-[calc(10px*var(--font-scale))] text-foreground/70 dark:bg-foreground/[0.055]"
          title={approval.description || approval.command}
        >
          {approval.command}
        </code>
      </Collapse>
    </PanelCard>
  );
}
