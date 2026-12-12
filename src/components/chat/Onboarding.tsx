import { useEffect, useRef } from "react";
import {
  ArrowRight,
  Check,
  FolderOpen,
  PlugsConnected,
  X,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useProviders } from "@/lib/providers";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { cn } from "@/lib/utils";

type OnboardingWorkspace = {
  id: string;
  name: string;
  path: string;
};

type OnboardingProps = {
  open: boolean;
  workspaces: OnboardingWorkspace[];
  activeWorkspaceId: string;
  onSelectWorkspace: (id: string) => void;
  onOpenProject: () => void;
  onOpenProviders: () => void;
  onClose: () => void;
};

/**
 * First-run welcome. It only asks for the two things the app cannot guess:
 * which workspace to open and whether a provider is configured. Everything
 * else stays at its default so the dialog never blocks a returning user.
 */
export function Onboarding({
  open,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onOpenProject,
  onOpenProviders,
  onClose,
}: OnboardingProps) {
  const { t } = useI18n();
  const { providers, defaultId } = useProviders();
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const provider = providers.find((entry) => entry.id === defaultId) ?? providers[0];
  const ready = Boolean(
    provider && (provider.apiKey.trim() || provider.kind === "openkilo"),
  );

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("onboarding.close")}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-background/75 backdrop-blur-[2px]"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("onboarding.title")}
        tabIndex={-1}
        className="animate-rise relative w-full max-w-[520px] overflow-hidden rounded-xl border border-border bg-card shadow-2xl outline-none"
      >
        <div className="flex items-start gap-3 border-b border-border/80 px-5 py-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-foreground font-mono text-[calc(13px*var(--font-scale))] font-bold text-background">
            &gt;_
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[calc(15px*var(--font-scale))] font-semibold tracking-tight">
              {t("onboarding.title")}
            </h2>
            <p className="mt-0.5 text-[calc(11.5px*var(--font-scale))] leading-5 text-muted-foreground">
              {t("onboarding.desc")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("onboarding.close")}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X weight="bold" className="size-3.5" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          <section>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-[calc(11px*var(--font-scale))] font-semibold uppercase tracking-wider text-muted-foreground">
              <FolderOpen className="size-3.5" />
              {t("onboarding.workspace")}
            </h3>
            <div className="space-y-1">
              {workspaces.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenProject}
                  className="flex w-full items-center gap-2 rounded-md border border-dashed border-border px-2.5 py-2 text-start text-[calc(11.5px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                >
                  <FolderOpen className="size-3.5 shrink-0" />
                  {t("onboarding.openFolder")}
                </button>
              ) : null}
              {workspaces.map((workspace) => {
                const active = workspace.id === activeWorkspaceId;
                return (
                  <button
                    key={workspace.id}
                    type="button"
                    onClick={() => onSelectWorkspace(workspace.id)}
                    aria-pressed={active}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-start transition-colors",
                      active
                        ? "border-border bg-muted/60"
                        : "border-transparent hover:bg-muted/40",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded-full border",
                        active
                          ? "border-foreground bg-foreground text-background"
                          : "border-border",
                      )}
                    >
                      {active ? <Check weight="bold" className="size-2.5" /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[calc(12px*var(--font-scale))] font-medium text-foreground">
                        {workspace.name}
                      </span>
                      <span
                        dir="ltr"
                        className="block truncate font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground"
                      >
                        {workspace.path}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-lg border border-border/70 bg-background/40 px-3 py-2.5">
            <div className="flex items-center gap-2">
              <PlugsConnected className="size-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
                  {t("onboarding.provider", {
                    provider: provider?.name ?? t("providers.custom"),
                  })}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      ready ? "bg-emerald-500" : "bg-amber-500",
                    )}
                  />
                  {ready ? t("onboarding.providerReady") : t("onboarding.providerMissing")}
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenProviders}
                className="shrink-0 rounded-md border border-border bg-card px-2 py-1 text-[calc(10.5px*var(--font-scale))] font-medium transition-colors hover:bg-muted"
              >
                {t("onboarding.configure")}
              </button>
            </div>
          </section>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/80 px-5 py-3">
          <button
            type="button"
            onClick={onOpenProviders}
            className="h-8 rounded-md px-2.5 text-[calc(11.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("onboarding.providers")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-[calc(11.5px*var(--font-scale))] font-semibold text-background transition-opacity hover:opacity-90"
          >
            {t("onboarding.start")}
            <ArrowRight weight="bold" className="size-3 rtl:-scale-x-100" />
          </button>
        </div>
      </div>
    </div>
  );
}
