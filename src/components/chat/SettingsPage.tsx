import { useEffect, useState, type ReactNode } from "react";
import {
  Database,
  GearSix,
  Info,
  PlugsConnected,
  PuzzlePiece,
  Robot,
  TerminalWindow,
  X,
} from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import { ProvidersSettings } from "@/components/chat/ProvidersSettings";
import { GeneralSettings } from "@/components/chat/settings/GeneralSettings";
import { AgentsSettings } from "@/components/chat/settings/AgentsSettings";
import { McpSkillsSettings } from "@/components/chat/settings/McpSkillsSettings";
import { TerminalSettings } from "@/components/chat/settings/TerminalSettings";
import { DataSettings } from "@/components/chat/settings/DataSettings";
import { AboutSettings } from "@/components/chat/settings/AboutSettings";
import { cn } from "@/lib/utils";

export type SettingsTab =
  | "general"
  | "providers"
  | "agents"
  | "mcp"
  | "terminal"
  | "data"
  | "about";

const TABS: { id: SettingsTab; labelKey: TKey; icon: ReactNode }[] = [
  {
    id: "general",
    labelKey: "settings.tab.general",
    icon: <GearSix weight="regular" className="size-3.5" />,
  },
  {
    id: "providers",
    labelKey: "settings.tab.providers",
    icon: <PlugsConnected weight="regular" className="size-3.5" />,
  },
  {
    id: "agents",
    labelKey: "settings.tab.agents",
    icon: <Robot weight="regular" className="size-3.5" />,
  },
  {
    id: "mcp",
    labelKey: "settings.tab.mcp",
    icon: <PuzzlePiece weight="regular" className="size-3.5" />,
  },
  {
    id: "terminal",
    labelKey: "settings.tab.terminal",
    icon: <TerminalWindow weight="regular" className="size-3.5" />,
  },
  {
    id: "data",
    labelKey: "settings.tab.data",
    icon: <Database weight="regular" className="size-3.5" />,
  },
  {
    id: "about",
    labelKey: "settings.tab.about",
    icon: <Info weight="regular" className="size-3.5" />,
  },
];

function isSettingsTab(value: string | undefined): value is SettingsTab {
  return TABS.some((entry) => entry.id === value);
}

type SettingsPageProps = {
  workspacePath: string;
  /** Section currently selected in the settings tab. */
  section?: string;
  onSectionChange?: (section: SettingsTab) => void;
  /** Closes the settings tab. */
  onClose: () => void;
};

/**
 * Full-page settings, rendered as a regular tab instead of a modal so the user
 * can keep it open next to a chat and switch back and forth.
 */
export function SettingsPage({
  workspacePath,
  section,
  onSectionChange,
  onClose,
}: SettingsPageProps) {
  const { t } = useI18n();
  const [tab, setTabState] = useState<SettingsTab>(
    isSettingsTab(section) ? section : "general",
  );

  useEffect(() => {
    if (isSettingsTab(section) && section !== tab) setTabState(section);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const setTab = (next: SettingsTab) => {
    setTabState(next);
    onSectionChange?.(next);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex shrink-0 items-center gap-3 border-b border-border/80 px-4 py-3">
        <span className="grid size-8 place-items-center rounded-lg border border-border/80 bg-card text-foreground">
          <GearSix weight="regular" className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[calc(13.5px*var(--font-scale))] font-semibold tracking-tight">
            {t("settings.title")}
          </h2>
          <p className="truncate text-[calc(11px*var(--font-scale))] text-muted-foreground">
            {t("settings.subtitle")}
          </p>
        </div>
        <span className="hidden text-[calc(10.5px*var(--font-scale))] text-muted-foreground sm:inline">
          {t("settings.autoSave")}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={t("settings.close")}
          aria-label={t("settings.close")}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X weight="bold" className="size-3.5" />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={t("settings.title")}
          className="flex w-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-border/70 bg-card/40 p-2"
        >
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setTab(entry.id)}
              aria-current={tab === entry.id ? "page" : undefined}
              className={cn(
                "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-start text-[calc(11.5px*var(--font-scale))] font-medium transition-colors",
                tab === entry.id
                  ? "bg-foreground/10 text-foreground"
                  : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
              )}
            >
              {entry.icon}
              <span className="truncate">{t(entry.labelKey)}</span>
            </button>
          ))}
        </nav>

        <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="mx-auto w-full max-w-[720px]">
            {tab === "general" ? <GeneralSettings /> : null}
            {tab === "providers" ? <ProvidersSettings /> : null}
            {tab === "agents" ? (
              <AgentsSettings workspacePath={workspacePath} />
            ) : null}
            {tab === "mcp" ? (
              <McpSkillsSettings workspacePath={workspacePath} />
            ) : null}
            {tab === "terminal" ? <TerminalSettings /> : null}
            {tab === "data" ? <DataSettings /> : null}
            {tab === "about" ? <AboutSettings /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
