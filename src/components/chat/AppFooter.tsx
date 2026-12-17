import {
  BatteryCharging,
  ClockCounterClockwise,
  GearSix,
  GitBranch,
  Moon,
  Scroll,
  Sun,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import type { ChatStatus } from "@/lib/chat-status";
import { cn } from "@/lib/utils";

type AppFooterProps = {
  workspaceName?: string;
  workspacePath?: string;
  branch?: string;
  /** Agent/model/provider of the focused chat pane. */
  status?: ChatStatus | null;
  onOpenSessions: () => void;
  onOpenLogs: () => void;
  onOpenSettings?: () => void;
  /** Enters power-saver mode; lives beside the settings gear. */
  onTogglePowerSaver?: () => void;
};

function FooterIcon({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

/**
 * Global status bar. Left: the session/log entry points and the active
 * workspace. Right: the agent, model and provider of the focused chat pane.
 */
export function AppFooter({
  workspaceName,
  workspacePath,
  branch,
  status,
  onOpenSessions,
  onOpenLogs,
  onOpenSettings,
  onTogglePowerSaver,
}: AppFooterProps) {
  const { t } = useI18n();
  const { theme, toggleTheme } = useTheme();

  return (
    <footer className="flex h-7 shrink-0 select-none items-center gap-2 border-t border-border/70 bg-background px-2 text-[calc(10px*var(--font-scale))] text-muted-foreground">
      <div className="flex shrink-0 items-center gap-0.5">
        <FooterIcon label={t("sessions.title")} onClick={onOpenSessions}>
          <ClockCounterClockwise weight="regular" className="size-3.5" />
        </FooterIcon>
        <FooterIcon label={t("logs.title")} onClick={onOpenLogs}>
          <Scroll weight="regular" className="size-3.5" />
        </FooterIcon>
      </div>

      <span className="h-3 w-px shrink-0 bg-border" aria-hidden="true" />

      <span className="flex min-w-0 shrink items-center gap-1.5">
        <span
          className="relative flex size-1.5 shrink-0"
          title={t("footer.status")}
          aria-label={t("footer.status")}
        >
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-40" />
          <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
        </span>
        <span
          className="max-w-[160px] truncate font-medium text-foreground/85"
          title={workspaceName}
        >
          {workspaceName ?? t("sidebar.workspace")}
        </span>
        {branch ? (
          <span className="flex shrink-0 items-center gap-1 rounded border border-border/80 px-1 py-px font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
            <GitBranch className="size-2.5" />
            {branch}
          </span>
        ) : null}
      </span>

      {workspacePath ? (
        <>
          <span className="h-3 w-px shrink-0 bg-border" aria-hidden="true" />
          <span
            dir="ltr"
            title={workspacePath}
            className="hidden min-w-0 truncate font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground/75 sm:inline"
          >
            {workspacePath}
          </span>
        </>
      ) : null}

      {status ? (
        <span className="ms-auto flex min-w-0 shrink-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn(
              "size-1 shrink-0 rounded-full",
              status.busy ? "animate-pulse bg-amber-500" : "bg-foreground/25",
            )}
          />
          <span className="max-w-28 truncate text-foreground/75">
            {status.agent}
          </span>
          <span className="text-border" aria-hidden="true">
            /
          </span>
          <span
            dir="ltr"
            className="max-w-48 truncate font-mono text-[calc(9.5px*var(--font-scale))] text-foreground/70"
            title={status.model}
          >
            {status.model}
          </span>
          <span className="hidden max-w-28 truncate text-muted-foreground/80 sm:inline">
            {status.provider}
          </span>
        </span>
      ) : null}

      {onOpenSettings || onTogglePowerSaver ? (
        <>
          <span
            className={cn("h-3 w-px shrink-0 bg-border", !status && "ms-auto")}
            aria-hidden="true"
          />
          <div className="flex shrink-0 items-center gap-0.5">
            <FooterIcon label={t("theme.toggle")} onClick={toggleTheme}>
              {theme === "dark" ? (
                <Sun weight="regular" className="size-3.5" />
              ) : (
                <Moon weight="regular" className="size-3.5" />
              )}
            </FooterIcon>
            {onTogglePowerSaver ? (
              <FooterIcon label={t("power.enter")} onClick={onTogglePowerSaver}>
                <BatteryCharging weight="regular" className="size-3.5" />
              </FooterIcon>
            ) : null}
            {onOpenSettings ? (
              <FooterIcon label={t("settings.open")} onClick={onOpenSettings}>
                <GearSix weight="regular" className="size-3.5" />
              </FooterIcon>
            ) : null}
          </div>
        </>
      ) : null}
    </footer>
  );
}
