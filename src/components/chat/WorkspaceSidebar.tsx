import { useEffect, useState } from "react";
import {
  CaretDown,
  ChatCircleDots,
  PencilSimple,
  Plus,
  TerminalWindow,
  Trash,
} from "@phosphor-icons/react";
import type { Workspace, WorkspaceSession } from "@/lib/workspaces";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Collapse } from "@/components/ui/collapse";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  ContextMenu,
  type ContextMenuItem,
} from "@/components/ui/context-menu";

type WorkspaceSidebarProps = {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  activeTabWorkspaceId?: string;
  activeSessionId?: string;
  onSelectWorkspace: (id: string) => void;
  onOpenSession: (workspaceId: string, session: WorkspaceSession) => void;
  onNewWorkspace: () => void;
  onRenameWorkspace: (id: string, name: string) => void;
  onRemoveWorkspace: (id: string) => void;
  onRenameSession: (workspaceId: string, sessionId: string, name: string) => void;
  onDeleteSession: (workspaceId: string, sessionId: string) => void;
};

type RowMenu = { x: number; y: number; items: ContextMenuItem[] };

export function WorkspaceSidebar({
  workspaces,
  activeWorkspaceId,
  activeTabWorkspaceId,
  activeSessionId,
  onSelectWorkspace,
  onOpenSession,
  onNewWorkspace,
  onRenameWorkspace,
  onRemoveWorkspace,
  onRenameSession,
  onDeleteSession,
}: WorkspaceSidebarProps) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const [pendingRemove, setPendingRemove] = useState<Workspace | null>(null);

  const openWorkspaceMenu = (
    event: React.MouseEvent,
    workspace: Workspace,
  ) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          id: "rename-workspace",
          label: t("sidebar.renameWorkspace"),
          icon: <PencilSimple className="size-3" />,
          onSelect: () => {
            const name = window.prompt(t("sidebar.renamePrompt"), workspace.name);
            if (name?.trim()) onRenameWorkspace(workspace.id, name);
          },
        },
        {
          id: "remove-workspace",
          label: t("sidebar.removeWorkspace"),
          icon: <Trash className="size-3" />,
          danger: true,
          disabled: workspaces.length <= 1,
          onSelect: () => {
            setPendingRemove(workspace);
          },
        },
      ],
    });
  };

  const openSessionMenu = (
    event: React.MouseEvent,
    workspace: Workspace,
    session: WorkspaceSession,
  ) => {
    event.preventDefault();
    const label = session.title ?? t(session.titleKey);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          id: "rename-session",
          label: t("sidebar.renameSession"),
          icon: <PencilSimple className="size-3" />,
          onSelect: () => {
            const name = window.prompt(t("sidebar.renamePrompt"), label);
            if (name?.trim()) {
              onRenameSession(workspace.id, session.id, name);
            }
          },
        },
        {
          id: "delete-session",
          label: t("sidebar.deleteSession"),
          icon: <Trash className="size-3" />,
          danger: true,
          onSelect: () => {
            onDeleteSession(workspace.id, session.id);
          },
        },
      ],
    });
  };

  useEffect(() => {
    setCollapsed((current) => {
      if (!current.has(activeWorkspaceId)) return current;
      const next = new Set(current);
      next.delete(activeWorkspaceId);
      return next;
    });
  }, [activeWorkspaceId]);

  const toggleWorkspace = (id: string) => {
    if (id !== activeWorkspaceId) {
      onSelectWorkspace(id);
      setCollapsed((current) => {
        if (!current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      return;
    }

    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <>
      <aside className="flex w-[238px] shrink-0 flex-col border-e border-border/70 bg-sidebar">
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/60 px-3">
        <span className="text-[calc(9.5px*var(--font-scale))] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          {t("sidebar.workspaces")}
        </span>
        <span className="font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70">
          {workspaces.length}
        </span>
        <button
          type="button"
          onClick={onNewWorkspace}
          title={t("sidebar.newWorkspace")}
          aria-label={t("sidebar.newWorkspace")}
          className="ms-auto grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Plus weight="bold" className="size-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
        {workspaces.map((workspace) => {
          const active = workspace.id === activeWorkspaceId;
          const open = !collapsed.has(workspace.id);

          return (
            <div key={workspace.id} className="mb-0.5">
              <button
                type="button"
                onClick={() => toggleWorkspace(workspace.id)}
                onContextMenu={(event) => openWorkspaceMenu(event, workspace)}
                aria-expanded={open}
                className={cn(
                  "group flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-start transition-colors",
                  active
                    ? "bg-muted/80 text-foreground"
                    : "text-foreground/85 hover:bg-muted/50 hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-md border font-mono text-[calc(8.5px*var(--font-scale))] font-semibold tracking-wide transition-colors",
                    active
                      ? "border-foreground/20 bg-foreground text-background"
                      : "border-border bg-card text-muted-foreground",
                  )}
                >
                  {workspace.initials}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[calc(12px*var(--font-scale))] leading-4 font-medium">
                    {workspace.name}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[calc(9px*var(--font-scale))] leading-3 text-muted-foreground">
                    <bdi dir="ltr">{workspace.path}</bdi>
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70">
                  {workspace.sessions.length}
                </span>
                <CaretDown
                  weight="bold"
                  className={cn(
                    "size-2.5 shrink-0 text-muted-foreground transition-transform",
                    !open && "-rotate-90 rtl:rotate-90",
                  )}
                />
              </button>

              <div className="ms-[17px] border-s border-border/50 pb-0.5 ps-1.5">
                <Collapse open={open}>
                  {workspace.sessions.length === 0 ? (
                    <p className="px-2 py-1.5 text-[calc(10px*var(--font-scale))] text-muted-foreground/70">
                      {t("sidebar.noSessions")}
                    </p>
                  ) : (
                    <ul className="space-y-px pt-0.5">
                      {workspace.sessions.map((session) => {
                        const sessionActive =
                          activeTabWorkspaceId === workspace.id &&
                          activeSessionId === session.id;

                        return (
                          <li key={session.id}>
                            <div
                              className={cn(
                                "group flex w-full items-center rounded-md transition-colors",
                                sessionActive
                                  ? "bg-card text-foreground shadow-xs"
                                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                              )}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenSession(workspace.id, session)
                                }
                                onContextMenu={(event) =>
                                  openSessionMenu(event, workspace, session)
                                }
                                className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1.5 text-start"
                              >
                                {session.kind === "terminal" ? (
                                  <TerminalWindow
                                    weight="regular"
                                    className="size-3.5 shrink-0"
                                  />
                                ) : (
                                  <ChatCircleDots
                                    weight="regular"
                                    className="size-3.5 shrink-0"
                                  />
                                )}
                                <span className="min-w-0 flex-1 truncate text-[calc(11px*var(--font-scale))] leading-4">
                                  {session.title ?? t(session.titleKey)}
                                </span>
                                {session.running ? (
                                  <span
                                    className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                                    aria-label={t("terminal.connected")}
                                  />
                                ) : null}
                              </button>
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onDeleteSession(workspace.id, session.id);
                                }}
                                title={t("sidebar.deleteSession")}
                                aria-label={t("sidebar.deleteSession")}
                                className="me-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-all hover:bg-rose-500/10 hover:text-rose-600 focus-visible:opacity-100 group-hover:opacity-100 dark:hover:text-rose-400"
                              >
                                <Trash className="size-3" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Collapse>
              </div>
            </div>
          );
        })}

        <button
          type="button"
          onClick={onNewWorkspace}
          className="mt-1 flex w-full items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground transition-colors hover:border-border hover:bg-muted/50 hover:text-foreground"
        >
          <Plus weight="bold" className="size-3" />
          {t("sidebar.newWorkspace")}
        </button>
      </div>
      </aside>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          label={t("sidebar.workspaces")}
          onClose={() => setMenu(null)}
        />
      ) : null}

      <ConfirmDialog
        open={pendingRemove !== null}
        title={t("sidebar.removeWorkspace")}
        description={
          pendingRemove
            ? t("sidebar.removeWorkspaceConfirm", { name: pendingRemove.name })
            : undefined
        }
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (pendingRemove) onRemoveWorkspace(pendingRemove.id);
          setPendingRemove(null);
        }}
        onClose={() => setPendingRemove(null)}
      />
    </>
  );
}
