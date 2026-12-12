import { useEffect, useRef, useState } from "react";
import {
  ChatCircleDots,
  FileCode,
  GearSix,
  Plus,
  Scroll,
  TerminalWindow,
  X,
} from "@phosphor-icons/react";
import type { Tab } from "@/lib/tabs";
import { useI18n } from "@/lib/i18n";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";

type TabBarProps = {
  tabs: Tab[];
  activeTabId: string | null;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onCloseMany: (ids: string[]) => void;
  onNewChat: () => void;
  onNewTerminal: () => void;
  /** Renders inline inside the title bar instead of as its own row. */
  embedded?: boolean;
};

function TabIcon({ kind }: { kind: Tab["kind"] }) {
  if (kind === "terminal") {
    return <TerminalWindow weight="regular" className="size-3.5 shrink-0" />;
  }
  if (kind === "file") {
    return <FileCode weight="regular" className="size-3.5 shrink-0" />;
  }
  if (kind === "logs") {
    return <Scroll weight="regular" className="size-3.5 shrink-0" />;
  }
  if (kind === "settings") {
    return <GearSix weight="regular" className="size-3.5 shrink-0" />;
  }
  return <ChatCircleDots weight="regular" className="size-3.5 shrink-0" />;
}

export function TabBar({
  tabs,
  activeTabId,
  onActivate,
  onClose,
  onCloseMany,
  onNewChat,
  onNewTerminal,
  embedded = false,
}: TabBarProps) {
  const { t } = useI18n();
  const stripRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; tabId: string } | null>(
    null,
  );

  useEffect(() => {
    const node = stripRef.current?.querySelector<HTMLElement>(
      '[data-active="true"]',
    );
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  const openMenu = (tabId: string, x: number, y: number) => {
    onActivate(tabId);
    setMenu({ x, y, tabId });
  };

  const menuItems = (tabId: string): ContextMenuItem[] => {
    const index = tabs.findIndex((tab) => tab.id === tabId);
    const others = tabs.filter((tab) => tab.id !== tabId).map((tab) => tab.id);
    const toTheRight = tabs.slice(index + 1).map((tab) => tab.id);

    return [
      {
        id: "close",
        label: t("tabs.close"),
        icon: <X weight="bold" className="size-3" />,
        danger: true,
        onSelect: () => onClose(tabId),
      },
      {
        id: "close-others",
        label: t("tabs.closeOthers"),
        disabled: others.length === 0,
        onSelect: () => onCloseMany(others),
      },
      {
        id: "close-right",
        label: t("tabs.closeRight"),
        disabled: toTheRight.length === 0,
        onSelect: () => onCloseMany(toTheRight),
      },
      {
        id: "new-chat",
        label: t("tabs.newChat"),
        icon: <ChatCircleDots className="size-3" />,
        onSelect: onNewChat,
      },
      {
        id: "new-terminal",
        label: t("tabs.newTerminal"),
        icon: <TerminalWindow className="size-3" />,
        onSelect: onNewTerminal,
      },
    ];
  };

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1",
        embedded
          ? "h-full flex-1"
          : "h-10 shrink-0 border-b border-border/70 bg-background/70 px-1.5 backdrop-blur-sm",
      )}
    >
      <div
        ref={stripRef}
        className="tab-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const label = tab.title ?? (tab.titleKey ? t(tab.titleKey) : tab.id);

          return (
            <div
              key={tab.id}
              data-active={active}
              onContextMenu={(event) => {
                event.preventDefault();
                openMenu(tab.id, event.clientX, event.clientY);
              }}
              className={cn(
                "group relative flex h-[30px] max-w-[230px] min-w-[96px] shrink-0 items-center rounded-md border transition-colors",
                active
                  ? "border-border/80 bg-card text-foreground shadow-xs"
                  : "border-transparent text-muted-foreground hover:bg-muted/55 hover:text-foreground",
              )}
            >
              <button
                type="button"
                onClick={() => onActivate(tab.id)}
                onAuxClick={(event) => {
                  if (event.button === 1) onClose(tab.id);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) {
                    return;
                  }
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openMenu(tab.id, rect.left + 12, rect.bottom + 2);
                }}
                title={label}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-s-md py-1.5 ps-2.5 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <TabIcon kind={tab.kind} />
                <span
                  dir={tab.kind === "file" ? "ltr" : undefined}
                  className={cn(
                    "min-w-0 truncate text-[calc(11.5px*var(--font-scale))] leading-4",
                    active ? "font-medium" : "font-normal",
                    tab.kind === "file" && "font-mono text-[calc(10.5px*var(--font-scale))]",
                  )}
                >
                  {label}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onClose(tab.id)}
                title={t("tabs.close")}
                aria-label={t("tabs.close")}
                className={cn(
                  "me-1 grid size-4 shrink-0 place-items-center rounded-sm text-muted-foreground transition-all hover:bg-muted hover:text-foreground",
                  active
                    ? "opacity-70"
                    : "opacity-0 group-hover:opacity-70 focus-visible:opacity-100",
                )}
              >
                <X weight="bold" className="size-2.5" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewChat}
          title={t("tabs.newChat")}
          aria-label={t("tabs.newChat")}
          className="ms-0.5 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Plus weight="bold" className="size-3.5" />
        </button>
      </div>

      <div className="ms-0.5 flex shrink-0 items-center gap-0.5 border-s border-border/60 ps-1">
        <button
          type="button"
          onClick={onNewTerminal}
          title={t("tabs.newTerminal")}
          aria-label={t("tabs.newTerminal")}
          className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <TerminalWindow weight="regular" className="size-3.5" />
        </button>
      </div>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t("tabs.menu")}
          items={menuItems(menu.tabId)}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
