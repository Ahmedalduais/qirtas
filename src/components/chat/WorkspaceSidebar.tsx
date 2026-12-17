import { useEffect, useState } from "react";
import {
  CaretDown,
  ChatCircleDots,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  TerminalWindow,
  Trash,
  X,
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
  const [query, setQuery] = useState("");
  const [sessionRename, setSessionRename] = useState<{
    workspaceId: string;
    sessionId: string;
  } | null>(null);
  const [workspaceRenameId, setWorkspaceRenameId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const sessionLabel = (session: WorkspaceSession) =>
    session.title ?? t(session.titleKey);

  const startSessionRename = (workspace: Workspace, session: WorkspaceSession) => {
    setWorkspaceRenameId(null);
    setSessionRename({ workspaceId: workspace.id, sessionId: session.id });
    setRenameDraft(sessionLabel(session));
  };

  const commitSessionRename = () => {
    if (!sessionRename) return;
    const target = sessionRename;
    const name = renameDraft.trim();
    setSessionRename(null);
    if (name) onRenameSession(target.workspaceId, target.sessionId, name);
  };

  const startWorkspaceRename = (workspace: Workspace) => {
    setSessionRename(null);
    setWorkspaceRenameId(workspace.id);
    setRenameDraft(workspace.name);
  };

  const commitWorkspaceRename = () => {
    if (!workspaceRenameId) return;
    const id = workspaceRenameId;
    const name = renameDraft.trim();
    setWorkspaceRenameId(null);
    if (name) onRenameWorkspace(id, name);
  };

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
          onSelect: () => startWorkspaceRename(workspace),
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
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          id: "rename-session",
          label: t("sidebar.renameSession"),
          icon: <PencilSimple className="size-3" />,
          onSelect: () => startSessionRename(workspace, session),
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

  const normalizedQuery = query.trim().toLowerCase();
  const visibleSessions = (workspace: Workspace): WorkspaceSession[] => {
    if (!normalizedQuery) return workspace.sessions;
    const workspaceMatches =
      workspace.name.toLowerCase().includes(normalizedQuery) ||
      workspace.path.toLowerCase().includes(normalizedQuery);
    if (workspaceMatches) return workspace.sessions;
    return workspace.sessions.filter((session) =>
      sessionLabel(session).toLowerCase().includes(normalizedQuery),
    );
  };
  const matchCount = workspaces.reduce(
    (total, workspace) => total + visibleSessions(workspace).length,
    0,
  );

  const rowActionClass =
    "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

  return (
    <>
      <aside className="flex w-[248px] shrink-0 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="flex items-center gap-1.5 px-3 pb-1.5 pt-3">
          <span className="text-[calc(10px*var(--font-scale))] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {t("sidebar.workspaces")}
          </span>
          <span className="rounded-full bg-muted px-1.5 py-px font-mono text-[calc(9px*var(--font-scale))] leading-4 text-muted-foreground">
            {workspaces.length}
          </span>
          <button
            type="button"
            onClick={onNewWorkspace}
            title={t("sidebar.newWorkspace")}
            aria-label={t("sidebar.newWorkspace")}
            className="ms-auto grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Plus weight="bold" className="size-3.5" />
          </button>
        </div>

        <div className="px-3 pb-2">
          <div className="flex items-center gap-1.5 rounded-md bg-background/70 px-2 ring-1 ring-inset ring-border/70 transition focus-within:ring-ring/60">
            <MagnifyingGlass className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setQuery("");
              }}
              placeholder={t("sidebar.searchSessions")}
              aria-label={t("sidebar.searchSessions")}
              className="h-7 min-w-0 flex-1 bg-transparent text-[calc(11.5px*var(--font-scale))] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("common.close")}
                className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X weight="bold" className="size-3" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {normalizedQuery && matchCount === 0 ? (
            <div className="px-3 py-8 text-center">
              <MagnifyingGlass className="mx-auto size-5 text-muted-foreground" />
              <p className="mt-2 text-[calc(11.5px*var(--font-scale))] text-muted-foreground">
                {t("sidebar.noSessionResults")}
              </p>
            </div>
          ) : (
            workspaces.map((workspace) => {
              const sessions = visibleSessions(workspace);
              if (normalizedQuery && sessions.length === 0) return null;
              const active = workspace.id === activeWorkspaceId;
              const open = normalizedQuery
                ? true
                : !collapsed.has(workspace.id);

              return (
                <div key={workspace.id} className="mb-1">
                  {workspaceRenameId === workspace.id ? (
                    <div
                      className={cn(
                        "group flex w-full items-center gap-2.5 rounded-lg px-2 py-[7px] text-start",
                        active
                          ? "bg-sidebar-accent text-sidebar-foreground"
                          : "text-foreground/90",
                      )}
                    >
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-lg text-[calc(10px*var(--font-scale))] font-semibold tracking-wide",
                          active
                            ? "bg-foreground text-background"
                            : "bg-background/80 text-muted-foreground ring-1 ring-inset ring-border/70",
                        )}
                      >
                        {workspace.initials}
                      </span>
                      <input
                        autoFocus
                        value={renameDraft}
                        dir="auto"
                        aria-label={t("sidebar.renameWorkspace")}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onFocus={(event) => event.target.select()}
                        onBlur={commitWorkspaceRename}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitWorkspaceRename();
                          else if (event.key === "Escape") setWorkspaceRenameId(null);
                        }}
                        className="h-7 min-w-0 flex-1 rounded-md bg-background px-2 text-[calc(12.5px*var(--font-scale))] font-medium text-foreground ring-1 ring-ring outline-none"
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggleWorkspace(workspace.id)}
                      onContextMenu={(event) => openWorkspaceMenu(event, workspace)}
                      aria-expanded={open}
                      title={workspace.path}
                      className={cn(
                        "group flex w-full items-center gap-2.5 rounded-lg px-2 py-[7px] text-start transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        active
                          ? "bg-sidebar-accent text-sidebar-foreground"
                          : "text-foreground/90 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                      )}
                    >
                      <span
                        className={cn(
                          "grid size-7 shrink-0 place-items-center rounded-lg text-[calc(10px*var(--font-scale))] font-semibold tracking-wide transition-colors",
                          active
                            ? "bg-foreground text-background"
                            : "bg-background/80 text-muted-foreground ring-1 ring-inset ring-border/70 group-hover:text-foreground",
                        )}
                      >
                        {workspace.initials}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[calc(12.5px*var(--font-scale))] font-medium leading-4">
                          {workspace.name}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground">
                          <bdi dir="ltr">{workspace.path}</bdi>
                        </span>
                      </span>
                      {workspace.sessions.length > 0 ? (
                        <span className="shrink-0 rounded-full bg-muted px-1.5 py-px font-mono text-[calc(9px*var(--font-scale))] leading-4 text-muted-foreground">
                          {workspace.sessions.length}
                        </span>
                      ) : null}
                      <CaretDown
                        weight="bold"
                        className={cn(
                          "size-3 shrink-0 text-muted-foreground transition-transform",
                          !open && "-rotate-90 rtl:rotate-90",
                        )}
                      />
                    </button>
                  )}

                  <div className="ms-[26px] pb-1 ps-2">
                    <Collapse open={open}>
                      {sessions.length === 0 ? (
                        <p className="px-2 py-1.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                          {t("sidebar.noSessions")}
                        </p>
                      ) : (
                        <ul className="space-y-px pt-1">
                          {sessions.map((session) => {
                            const sessionActive =
                              activeTabWorkspaceId === workspace.id &&
                              activeSessionId === session.id;
                            const renamingThisSession =
                              sessionRename?.workspaceId === workspace.id &&
                              sessionRename.sessionId === session.id;

                            return (
                              <li key={session.id}>
                                <div
                                  className={cn(
                                    "group relative flex w-full items-center rounded-md transition-colors",
                                    sessionActive
                                      ? "bg-sidebar-accent text-sidebar-foreground"
                                      : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                                  )}
                                >
                                  {sessionActive ? (
                                    <span
                                      aria-hidden="true"
                                      className="absolute inset-y-1 start-0 w-[3px] rounded-full bg-foreground/60"
                                    />
                                  ) : null}
                                  {renamingThisSession ? (
                                    <div className="flex min-w-0 flex-1 items-center gap-2 px-2 py-[6px]">
                                      {session.kind === "terminal" ? (
                                        <TerminalWindow
                                          weight="regular"
                                          className="size-3.5 shrink-0 text-muted-foreground"
                                        />
                                      ) : (
                                        <ChatCircleDots
                                          weight="regular"
                                          className="size-3.5 shrink-0 text-muted-foreground"
                                        />
                                      )}
                                      <input
                                        autoFocus
                                        value={renameDraft}
                                        dir="auto"
                                        aria-label={t("sidebar.renameSession")}
                                        onChange={(event) =>
                                          setRenameDraft(event.target.value)
                                        }
                                        onFocus={(event) => event.target.select()}
                                        onBlur={commitSessionRename}
                                        onKeyDown={(event) => {
                                          if (event.key === "Enter") commitSessionRename();
                                          else if (event.key === "Escape") setSessionRename(null);
                                        }}
                                        className="h-6 min-w-0 flex-1 rounded bg-background px-1.5 text-[calc(11.5px*var(--font-scale))] text-foreground ring-1 ring-ring outline-none"
                                      />
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenSession(workspace.id, session)
                                      }
                                      onContextMenu={(event) =>
                                        openSessionMenu(event, workspace, session)
                                      }
                                      className="flex min-w-0 flex-1 items-center gap-2 px-2 py-[6px] text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                    >
                                      {session.kind === "terminal" ? (
                                        <TerminalWindow
                                          weight="regular"
                                          className={cn(
                                            "size-3.5 shrink-0",
                                            sessionActive && "text-foreground/80",
                                          )}
                                        />
                                      ) : (
                                        <ChatCircleDots
                                          weight="regular"
                                          className={cn(
                                            "size-3.5 shrink-0",
                                            sessionActive && "text-foreground/80",
                                          )}
                                        />
                                      )}
                                      <span
                                        className={cn(
                                          "min-w-0 flex-1 truncate text-[calc(11.5px*var(--font-scale))] leading-4",
                                          sessionActive && "font-medium",
                                        )}
                                      >
                                        {sessionLabel(session)}
                                      </span>
                                      {session.running ? (
                                        <span
                                          className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
                                          aria-label={t("terminal.connected")}
                                        />
                                      ) : null}
                                    </button>
                                  )}
                                  <div className="me-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                                    <button
                                      type="button"
                                      onClick={() => startSessionRename(workspace, session)}
                                      title={t("sidebar.renameSession")}
                                      aria-label={t("sidebar.renameSession")}
                                      className={rowActionClass}
                                    >
                                      <PencilSimple className="size-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        onDeleteSession(workspace.id, session.id);
                                      }}
                                      title={t("sidebar.deleteSession")}
                                      aria-label={t("sidebar.deleteSession")}
                                      className={cn(
                                        rowActionClass,
                                        "hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400",
                                      )}
                                    >
                                      <Trash className="size-3" />
                                    </button>
                                  </div>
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
            })
          )}

          <button
            type="button"
            onClick={onNewWorkspace}
            className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border px-2 py-2 text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:border-ring/50 hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Plus weight="bold" className="size-3.5" />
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
