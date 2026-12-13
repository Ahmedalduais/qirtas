import {
  ArrowsInSimple,
  ArrowsOutSimple,
  BatteryCharging,
  Copy,
  GearSix,
  Minus,
  Square,
  SquaresFour,
  TreeStructure,
  X,
} from "@phosphor-icons/react";
import type { Tab } from "@/lib/tabs";
import { useI18n } from "@/lib/i18n";
import { useWindowControls } from "@/lib/window";
import { TabBar } from "@/components/chat/TabBar";
import { cn } from "@/lib/utils";

type TitleBarProps = {
  workspacesOpen: boolean;
  filesOpen: boolean;
  onToggleWorkspaces: () => void;
  onToggleFiles: () => void;
  filesAvailable: boolean;
  tabs: Tab[];
  activeTabId: string | null;
  onActivateTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onCloseTabs: (ids: string[]) => void;
  onNewChat: () => void;
  onNewTerminal: () => void;
  onPowerSaver: () => void;
};

function panelButton(open: boolean) {
  return cn(
    "grid size-7 shrink-0 place-items-center rounded-md border transition-colors",
    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    open
      ? "border-border bg-muted text-foreground"
      : "border-transparent text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground",
  );
}

export function TitleBar({
  workspacesOpen,
  filesOpen,
  onToggleWorkspaces,
  onToggleFiles,
  filesAvailable,
  tabs,
  activeTabId,
  onActivateTab,
  onCloseTab,
  onCloseTabs,
  onNewChat,
  onNewTerminal,
  onPowerSaver,
}: TitleBarProps) {
  const { t } = useI18n();
  const {
    maximized,
    fullscreen,
    minimize,
    toggleMaximize,
    close,
    toggleFullscreen,
  } = useWindowControls();

  return (
    <header
      data-tauri-drag-region
      className="relative z-30 flex h-11 shrink-0 select-none items-center gap-1.5 border-b border-border/70 bg-background px-1.5"
    >
      <div
        data-tauri-drag-region
        className="flex shrink-0 items-center gap-0.5"
      >
        <button
          type="button"
          onClick={onToggleWorkspaces}
          aria-pressed={workspacesOpen}
          title={t("sidebar.toggleWorkspaces")}
          aria-label={t("sidebar.toggleWorkspaces")}
          className={panelButton(workspacesOpen)}
        >
          <SquaresFour weight="regular" className="size-4" />
        </button>
        <button
          type="button"
          onClick={onToggleFiles}
          disabled={!filesAvailable}
          aria-pressed={filesOpen}
          title={t("sidebar.toggleFiles")}
          aria-label={t("sidebar.toggleFiles")}
          className={cn(
            panelButton(filesOpen),
            "disabled:pointer-events-none disabled:opacity-30",
          )}
        >
          <TreeStructure weight="regular" className="size-4" />
        </button>
      </div>

      <span
        data-tauri-drag-region
        className="h-4 w-px shrink-0 bg-border"
        aria-hidden="true"
      />

      <TabBar
        embedded
        tabs={tabs}
        activeTabId={activeTabId}
        onActivate={onActivateTab}
        onClose={onCloseTab}
        onCloseMany={onCloseTabs}
        onNewChat={onNewChat}
        onNewTerminal={onNewTerminal}
      />

      <div
        data-tauri-drag-region
        className="flex shrink-0 items-center gap-1.5"
      >
        <button
          type="button"
          onClick={onPowerSaver}
          title={t("power.enter")}
          aria-label={t("power.enter")}
          className="grid size-6 place-items-center rounded-md border border-border/80 bg-card/70 text-foreground transition-colors hover:bg-muted"
        >
          <BatteryCharging weight="regular" className="size-3.5" />
        </button>

        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new Event("cersei:open-settings"))
          }
          title={t("settings.open")}
          aria-label={t("settings.open")}
          className="grid size-6 place-items-center rounded-md border border-border/80 bg-card/70 text-foreground transition-colors hover:bg-muted"
        >
          <GearSix weight="regular" className="size-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void toggleFullscreen()}
          aria-pressed={fullscreen}
          title={
            fullscreen ? t("window.exitFullscreen") : t("window.fullscreen")
          }
          aria-label={
            fullscreen ? t("window.exitFullscreen") : t("window.fullscreen")
          }
          className={cn(
            "grid size-6 place-items-center rounded-md border transition-colors",
            fullscreen
              ? "border-border bg-muted text-foreground"
              : "border-border/80 bg-card/70 text-foreground hover:bg-muted",
          )}
        >
          {fullscreen ? (
            <ArrowsInSimple className="size-3.5" />
          ) : (
            <ArrowsOutSimple className="size-3.5" />
          )}
        </button>

        <div
          data-tauri-drag-region
          className="ms-0.5 flex items-center gap-0.5 border-s border-border/70 ps-1.5"
        >
          <button
            type="button"
            onClick={minimize}
            title={t("window.minimize")}
            aria-label={t("window.minimize")}
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Minus weight="bold" className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void toggleMaximize()}
            title={maximized ? t("window.restore") : t("window.maximize")}
            aria-label={maximized ? t("window.restore") : t("window.maximize")}
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {maximized ? (
              <Copy weight="regular" className="size-3.5" />
            ) : (
              <Square weight="regular" className="size-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={close}
            title={t("window.close")}
            aria-label={t("window.close")}
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-rose-500 hover:text-white"
          >
            <X weight="bold" className="size-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
