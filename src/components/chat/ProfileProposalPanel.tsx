import { useState } from "react";
import {
  CaretDown,
  Check,
  ShieldWarning,
  Sparkle,
  X,
} from "@phosphor-icons/react";
import type { ProfileProposal } from "@/lib/agent-profiles";
import { formatNumber } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PanelCard, PanelIcon } from "@/components/chat/PanelCard";

type ProfileProposalPanelProps = {
  proposal: ProfileProposal;
  saving?: boolean;
  error?: string | null;
  onApprove: () => void;
  onReject: () => void;
};

const DANGEROUS = new Set([
  "bash",
  "powershell",
  "write",
  "edit",
  "multiEdit",
  "applyPatch",
  "notebookEdit",
  "cronCreate",
  "remoteTrigger",
]);

/**
 * Review card for an agent profile proposed by Qirtas Architect. Nothing is
 * saved until the user presses Approve.
 */
export function ProfileProposalPanel({
  proposal,
  saving = false,
  error,
  onApprove,
  onReject,
}: ProfileProposalPanelProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const { profile, existing, warnings } = proposal;
  const diffTools = existing
    ? profile.tools.filter((tool) => !existing.tools.includes(tool))
    : profile.tools;
  const risky = profile.tools.filter((tool) => DANGEROUS.has(tool));
  const policyRisky = profile.permissionPolicy === "allow-all";

  return (
    <PanelCard inline animate={false} accent className="mb-2">
      <div className="flex items-start gap-2 px-2.5 py-2">
        <PanelIcon className="mt-0.5">
          <Sparkle weight="fill" className="size-3.5" />
        </PanelIcon>
        <div className="min-w-0 flex-1">
          <p className="font-heading text-[calc(12px*var(--font-scale))] font-semibold leading-4 text-foreground">
            {t("agent.proposal.title", { name: profile.name })}
          </p>
          <p className="mt-1 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground/75">
            {profile.description || t("agent.proposal.noDescription")}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/60">
            <span dir="ltr">{profile.id}</span>
            <span aria-hidden="true" className="text-muted-foreground/30">
              ·
            </span>
            <span>
              {t(
                proposal.action === "update"
                  ? "agent.proposal.update"
                  : proposal.action === "builtin"
                    ? "agent.proposal.duplicate"
                    : "agent.proposal.create",
              )}
            </span>
            <span aria-hidden="true" className="text-muted-foreground/30">
              ·
            </span>
            <span className={cn(policyRisky && "text-destructive/90")}>
              {profile.permissionPolicy}
            </span>
            <span aria-hidden="true" className="text-muted-foreground/30">
              ·
            </span>
            <span dir="ltr" className="tabular-nums">
              {formatNumber(profile.maxTurns)} · {formatNumber(profile.maxTokens)} tk
            </span>
          </div>

          {warnings.length > 0 || risky.length > 0 ? (
            <div className="mt-2 flex items-start gap-1 text-[calc(10px*var(--font-scale))] leading-4 text-foreground/60">
              <ShieldWarning className="mt-0.5 size-3 shrink-0" />
              <span>
                {warnings.length > 0
                  ? warnings.join(" · ")
                  : t("agent.proposal.riskyTools")}
                {risky.length > 0 ? ` — ${risky.join(", ")}` : ""}
              </span>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => setOpen((current) => !current)}
            className="mt-2 flex items-center gap-1 text-[calc(10px*var(--font-scale))] font-medium text-foreground/65 transition-colors hover:text-foreground"
          >
            <CaretDown
              className={cn("size-2.5 transition-transform", open && "rotate-180")}
            />
            {t("agent.proposal.details", { count: profile.tools.length })}
          </button>

          {open ? (
            <div className="mt-2 space-y-2 rounded-lg bg-foreground/[0.03] p-2.5 dark:bg-foreground/[0.05]">
              <div className="flex flex-wrap gap-1">
                {profile.tools.map((tool) => (
                  <span
                    key={tool}
                    className={cn(
                      "rounded-md px-1.5 py-0.5 font-mono text-[calc(9px*var(--font-scale))]",
                      diffTools.includes(tool)
                        ? "bg-foreground/[0.07] text-foreground/80"
                        : "text-muted-foreground/70",
                      DANGEROUS.has(tool) && "text-destructive/90",
                    )}
                  >
                    {tool}
                  </span>
                ))}
              </div>
              <pre
                dir="ltr"
                className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background/50 p-2 font-mono text-[calc(9px*var(--font-scale))] leading-4 text-muted-foreground/80"
              >
                {profile.systemPrompt || "—"}
              </pre>
            </div>
          ) : null}

          {error ? (
            <p className="mt-1.5 font-mono text-[calc(10px*var(--font-scale))] leading-4 text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex items-center justify-end gap-1.5 border-t border-border/50 px-2.5 py-1.5">
        <button
          type="button"
          onClick={onReject}
          disabled={saving}
          className="flex h-7 items-center gap-1 rounded-md px-2 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-50"
        >
          <X weight="bold" className="size-3" />
          {t("agent.proposal.reject")}
        </button>
        <button
          type="button"
          onClick={onApprove}
          disabled={saving}
          className="flex h-7 items-center gap-1 rounded-md bg-foreground px-2.5 text-[calc(10.5px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          <Check weight="bold" className="size-3" />
          {saving ? t("agent.proposal.saving") : t("agent.proposal.approve")}
        </button>
      </div>
    </PanelCard>
  );
}
