import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  BatteryCharging,
  ChatCircleDots,
  ClockCounterClockwise,
  Files,
  FolderOpen,
  GearSix,
  Moon,
  Plus,
  Scroll,
  SidebarSimple,
  TerminalWindow,
  X,
} from "@phosphor-icons/react";
import { TitleBar } from "@/components/chat/TitleBar";
import { CommandPalette, type PaletteAction } from "@/components/chat/CommandPalette";
import { Onboarding } from "@/components/chat/Onboarding";
import {
  OpenProjectDialog,
  type OpenProjectRequest,
} from "@/components/chat/OpenProjectDialog";
import { AppErrorBoundary } from "@/components/AppErrorBoundary";
import { ToastHost } from "@/components/ui/toasts";
import { WorkspaceSidebar } from "@/components/chat/WorkspaceSidebar";
import { FileTreeSidebar } from "@/components/chat/FileTreeSidebar";
import { AppFooter } from "@/components/chat/AppFooter";
import { PaneLayout } from "@/components/chat/PaneLayout";
import type { SettingsTab } from "@/components/chat/SettingsPage";
import { logEvent } from "@/lib/app-log";
import { firstChatPaneId, useChatStatus } from "@/lib/chat-status";
import { pickFolder } from "@/lib/folder-picker";
import { I18nProvider, useI18n } from "@/lib/i18n";
import { ThemeProvider, useTheme } from "@/lib/theme";
import {
  FONT_SIZE_DEFAULT,
  SettingsProvider,
  useFontSettings,
} from "@/lib/settings";
import {
  PreferencesProvider,
  matchesShortcut,
  usePreferences,
} from "@/lib/preferences";
import { useAppZoom, useResizeLimit } from "@/lib/window";
import { createPane, listPanes, updatePane, type PaneNode } from "@/lib/panes";
import {
  isNativeTerminal,
  listCachedTerminalIds,
  terminalPrune,
} from "@/lib/terminal-api";
import { disposeTerminal } from "@/lib/terminal-dispose";
import { agentClose } from "@/lib/agent";
import { resolveAgentSessionId } from "@/lib/agent-chat";
import { forgetChatSnapshot, writeChatSnapshot } from "@/lib/chat-cache";
import {
  type FileNode,
  type Workspace,
  type WorkspaceSession,
} from "@/lib/workspaces";
import { fsList, gitStatus, isNativeFs, isVirtualPath, toFileNodes } from "@/lib/fs";
import { rememberProject } from "@/lib/recent-projects";
import { smartChatTitle } from "@/lib/smart-title";
import {
  deleteSession,
  loadResumeMessages,
  renameSession,
  type SessionEntry,
} from "@/lib/sessions";
import type { OpenFile, Tab } from "@/lib/tabs";
import {
  clampFilesTreeWidth,
  clampFilesWidth,
  loadLayout,
  saveLayout,
  type StoredLayout,
} from "@/lib/session-layout";
import { cn } from "@/lib/utils";
import "./App.css";

// Secondary views load on first use so the initial chat bundle stays small.
const FileView = lazy(() =>
  import("@/components/chat/FileView").then((module) => ({
    default: module.FileView,
  })),
);
const LogsView = lazy(() =>
  import("@/components/chat/LogsView").then((module) => ({
    default: module.LogsView,
  })),
);
const SettingsPage = lazy(() =>
  import("@/components/chat/SettingsPage").then((module) => ({
    default: module.SettingsPage,
  })),
);
const SessionsDialog = lazy(() =>
  import("@/components/chat/SessionsDialog").then((module) => ({
    default: module.SessionsDialog,
  })),
);

/** Seeded demo workspaces retired from earlier builds. */
const RETIRED_WORKSPACES = new Set(["atlas", "cersei-web"]);

/** Drops retired demo workspaces (and their tabs) from a stored layout. */
function sanitizeLayout(restored: StoredLayout | null): StoredLayout | null {
  if (!restored) return null;
  const workspaces = restored.workspaces.filter(
    (workspace) => !RETIRED_WORKSPACES.has(workspace.id),
  );
  if (workspaces.length === restored.workspaces.length) return restored;
  if (workspaces.length === 0) return null;

  const ids = new Set(workspaces.map((workspace) => workspace.id));
  const tabs = restored.tabs.filter(
    (tab) => tab.kind === "logs" || ids.has(tab.workspaceId),
  );

  const openFiles = restored.openFiles.filter((file) =>
    ids.has(file.workspaceId),
  );
  const activeFilePaths: Record<string, string> = {};
  for (const [workspaceId, path] of Object.entries(restored.activeFilePaths)) {
    if (
      ids.has(workspaceId) &&
      openFiles.some(
        (file) => file.workspaceId === workspaceId && file.path === path,
      )
    ) {
      activeFilePaths[workspaceId] = path;
    }
  }

  return {
    ...restored,
    workspaces,
    tabs,
    activeTabId: tabs.some((tab) => tab.id === restored.activeTabId)
      ? restored.activeTabId
      : (tabs[0]?.id ?? null),
    activeWorkspaceId: ids.has(restored.activeWorkspaceId)
      ? restored.activeWorkspaceId
      : workspaces[0].id,
    openFiles,
    activeFilePaths,
    filesWidth: clampFilesWidth(restored.filesWidth),
    filesTreeWidth: clampFilesTreeWidth(restored.filesTreeWidth),
  };
}

const initialTabs: Tab[] = [];

function Shell() {
  const { t, isRTL } = useI18n();
  const { zoom, native } = useAppZoom();
  const { setFontScale } = useFontSettings();

  // Ctrl/Cmd+0 returns BOTH scalings to the standard 100%: the webview
  // zoom (handled in useAppZoom) and the font scale.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "0") {
        setFontScale(FONT_SIZE_DEFAULT);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setFontScale]);
  const { theme, setTheme } = useTheme();
  const { shortcuts, powerSaver, togglePowerSaver, lastAgentId, setLastAgentId } =
    usePreferences();
  useResizeLimit(powerSaver);

  const [restored] = useState(() => sanitizeLayout(loadLayout()));
  const [workspaces, setWorkspaces] = useState<Workspace[]>(
    () => restored?.workspaces ?? [],
  );
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(
    () => restored?.activeWorkspaceId ?? "",
  );
  const [tabs, setTabs] = useState<Tab[]>(() => restored?.tabs ?? initialTabs);
  const [activeTabId, setActiveTabId] = useState<string | null>(
    () => restored?.activeTabId ?? null,
  );
  // Files open in the large files sidebar, independent of the main tabs.
  const [openFiles, setOpenFiles] = useState<OpenFile[]>(
    () => restored?.openFiles ?? [],
  );
  const [activeFilePaths, setActiveFilePaths] = useState<Record<string, string>>(
    () => restored?.activeFilePaths ?? {},
  );
  const [filesWidth, setFilesWidth] = useState(() =>
    clampFilesWidth(restored?.filesWidth),
  );
  const [filesTreeWidth, setFilesTreeWidth] = useState(() =>
    clampFilesTreeWidth(restored?.filesTreeWidth),
  );

  const [workspacesOpen, setWorkspacesOpen] = useState(() =>
    restored
      ? restored.workspacesOpen
      : typeof window === "undefined" || window.innerWidth >= 900,
  );
  const [filesOpen, setFilesOpen] = useState(() =>
    restored
      ? restored.filesOpen
      : typeof window === "undefined" || window.innerWidth >= 1180,
  );
  // Shrinking the window below the startup thresholds folds the side
  // panels away instead of squeezing the chat (expanding never reopens
  // them on its own — the title-bar toggles stay in charge of that).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const workspacesQuery = window.matchMedia("(max-width: 899px)");
    const filesQuery = window.matchMedia("(max-width: 1179px)");
    const apply = () => {
      if (workspacesQuery.matches) setWorkspacesOpen(false);
      if (filesQuery.matches) setFilesOpen(false);
    };
    apply();
    workspacesQuery.addEventListener("change", apply);
    filesQuery.addEventListener("change", apply);
    return () => {
      workspacesQuery.removeEventListener("change", apply);
      filesQuery.removeEventListener("change", apply);
    };
  }, []);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [openProjectOpen, setOpenProjectOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [trees, setTrees] = useState<Record<string, FileNode[]>>(() => ({}));
  const [onboardingOpen, setOnboardingOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    return !restored && !window.localStorage.getItem("cersei-onboarded");
  });
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );

  const seq = useRef(0);

  useEffect(() => {
    saveLayout({
      tabs,
      workspaces,
      activeTabId,
      activeWorkspaceId,
      workspacesOpen,
      filesOpen,
      openFiles,
      activeFilePaths,
      filesWidth,
      filesTreeWidth,
    });
  }, [
    tabs,
    workspaces,
    activeTabId,
    activeWorkspaceId,
    workspacesOpen,
    filesOpen,
    openFiles,
    activeFilePaths,
    filesWidth,
    filesTreeWidth,
  ]);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  useEffect(() => {
    if (!isNativeTerminal) return;
    // Close shells orphaned by a previous webview reload. Fresh terminal panes
    // have not opened a PTY yet, so the cache is normally empty here.
    void terminalPrune(listCachedTerminalIds()).catch(() => {});
  }, []);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === activeWorkspaceId) ??
    workspaces[0];
  const workspaceOpenFiles = activeWorkspace
    ? openFiles.filter((file) => file.workspaceId === activeWorkspace.id)
    : [];
  const activeOpenFile =
    workspaceOpenFiles.find(
      (file) => file.path === activeFilePaths[activeWorkspace?.id ?? ""],
    ) ??
    workspaceOpenFiles[workspaceOpenFiles.length - 1];
  const statusPaneId =
    activeTab?.layout && activeTab.kind !== "logs"
      ? firstChatPaneId(activeTab.layout)
      : null;
  const chatStatus = useChatStatus(statusPaneId);

  const pathFor = (workspaceId: string) =>
    workspaces.find((workspace) => workspace.id === workspaceId)?.path ?? "~";

  const activateTab = (id: string) => {
    setActiveTabId(id);
    const tab = tabs.find((entry) => entry.id === id);
    if (tab) setActiveWorkspaceId(tab.workspaceId);
  };

  const disposeTab = (closing: Tab | undefined) => {
    if (!closing?.layout) return;
    for (const pane of listPanes(closing.layout)) {
      if (pane.kind === "terminal") {
        disposeTerminal(pane.id);
      } else if (pane.kind === "chat") {
        forgetChatSnapshot(pane.id);
        void agentClose(resolveAgentSessionId(pane.id, pane.sessionId)).catch(
          () => {},
        );
      }
    }
  };

  const closeTabs = (ids: string[]) => {
    if (ids.length === 0) return;
    const closing = tabs.filter((tab) => ids.includes(tab.id));
    closing.forEach(disposeTab);

    const next = tabs.filter((tab) => !ids.includes(tab.id));
    setTabs(next);
    logEvent("info", "app", `closed ${ids.length} tab${ids.length === 1 ? "" : "s"}`);

    if (activeTabId && ids.includes(activeTabId)) {
      const firstIndex = Math.min(
        ...closing
          .map((tab) => tabs.findIndex((entry) => entry.id === tab.id))
          .filter((index) => index >= 0),
      );
      const fallback =
        next[Math.min(Number.isFinite(firstIndex) ? firstIndex : 0, next.length - 1)] ??
        null;
      setActiveTabId(fallback?.id ?? null);
      if (fallback) setActiveWorkspaceId(fallback.workspaceId);
    }
  };

  const closeTab = (id: string) => closeTabs([id]);

  /* ------------------------------------------------------------------ */
  /* Workspace & session management                                      */
  /* ------------------------------------------------------------------ */

  const workspaceInitials = (name: string) =>
    name
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "WS";

  const renameWorkspace = (id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setWorkspaces((current) =>
      current.map((workspace) =>
        workspace.id === id
          ? { ...workspace, name: trimmed, initials: workspaceInitials(trimmed) }
          : workspace,
      ),
    );
    logEvent("info", "app", `renamed workspace ${id}`);
  };

  /** Removes a workspace from the sidebar and closes the tabs it owns. */
  const removeWorkspace = (id: string) => {
    if (workspaces.length <= 1) return;
    const owned = tabs.filter((tab) => tab.workspaceId === id);
    closeTabs(owned.map((tab) => tab.id));
    const remaining = workspaces.filter((workspace) => workspace.id !== id);
    setWorkspaces(remaining);
    if (activeWorkspaceId === id) {
      setActiveWorkspaceId(remaining[0]?.id ?? "");
    }
    setTrees((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setOpenFiles((current) =>
      current.filter((file) => file.workspaceId !== id),
    );
    setActiveFilePaths((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    logEvent("info", "app", `removed workspace ${id}`);
  };

  /** Panes in a workspace that belong to one sidebar session. */
  const panesForSession = (workspaceId: string, sessionId: string) =>
    tabs
      .filter((tab) => tab.workspaceId === workspaceId && tab.layout)
      .flatMap((tab) =>
        listPanes(tab.layout!).filter((pane) => pane.sessionId === sessionId),
      );

  /** Whether a pane is showing the saved row the sessions dialog refers to. */
  const paneMatchesSession = (pane: PaneNode, entry: SessionEntry) =>
    pane.type === "leaf" &&
    (entry.source === "local"
      ? pane.id === (entry.paneId ?? entry.id)
      : resolveAgentSessionId(pane.id, pane.sessionId) === entry.id);

  const sessionEntryFor = (pane: {
    id: string;
    sessionId?: string;
  }): SessionEntry => ({
    id: resolveAgentSessionId(pane.id, pane.sessionId),
    title: "",
    provider: "",
    model: "",
    updatedAt: 0,
    messages: 0,
    size: 0,
    preview: "",
    source: isNativeFs ? "native" : "local",
    paneId: pane.id,
  });

  const renameWorkspaceSession = (
    workspaceId: string,
    sessionId: string,
    name: string,
  ) => {
    const trimmed = name.trim();
    if (!trimmed) return;

    setWorkspaces((current) =>
      current.map((workspace) =>
        workspace.id === workspaceId
          ? {
              ...workspace,
              sessions: workspace.sessions.map((session) =>
                session.id === sessionId
                  ? { ...session, title: trimmed }
                  : session,
              ),
            }
          : workspace,
      ),
    );

    setTabs((current) =>
      current.map((tab) => {
        if (tab.workspaceId !== workspaceId) return tab;
        let layout = tab.layout;
        if (layout) {
          for (const pane of listPanes(layout)) {
            if (pane.sessionId === sessionId) {
              layout = updatePane(layout, pane.id, { title: trimmed });
            }
          }
        }
        return tab.sessionId === sessionId || layout !== tab.layout
          ? {
              ...tab,
              layout,
              title: tab.sessionId === sessionId ? trimmed : tab.title,
            }
          : tab;
      }),
    );

    for (const pane of panesForSession(workspaceId, sessionId)) {
      void renameSession(sessionEntryFor(pane), trimmed).catch(() => {});
    }
  };

  const deleteWorkspaceSession = (workspaceId: string, sessionId: string) => {
    const panes = panesForSession(workspaceId, sessionId);
    for (const pane of panes) {
      if (pane.kind === "terminal") {
        disposeTerminal(pane.id);
      } else {
        forgetChatSnapshot(pane.id);
        void agentClose(resolveAgentSessionId(pane.id, pane.sessionId)).catch(
          () => {},
        );
      }
      void deleteSession(sessionEntryFor(pane)).catch(() => {});
    }

    closeTabs(
      tabs
        .filter(
          (tab) =>
            tab.workspaceId === workspaceId && tab.sessionId === sessionId,
        )
        .map((tab) => tab.id),
    );

    setWorkspaces((current) =>
      current.map((workspace) =>
        workspace.id === workspaceId
          ? {
              ...workspace,
              sessions: workspace.sessions.filter(
                (session) => session.id !== sessionId,
              ),
            }
          : workspace,
      ),
    );
    logEvent("info", "app", `deleted session ${sessionId}`);
  };

  /**
   * Removes a saved session from the sessions dialog.
   *
   * A tab showing it is closed first: otherwise the live agent would rewrite
   * the file on its next turn and the deleted session would reappear.
   */
  const deleteSavedSession = async (entry: SessionEntry): Promise<boolean> => {
    const open = tabs.filter(
      (tab) =>
        Boolean(tab.layout) &&
        listPanes(tab.layout!).some((pane) => paneMatchesSession(pane, entry)),
    );
    if (open.length === 0) return deleteSession(entry);

    for (const tab of open) {
      if (tab.sessionId) {
        deleteWorkspaceSession(tab.workspaceId, tab.sessionId);
      } else {
        closeTab(tab.id);
      }
    }
    return true;
  };

  const openSession = (workspaceId: string, session: WorkspaceSession) => {
    setActiveWorkspaceId(workspaceId);

    const existing = tabs.find(
      (tab) => tab.workspaceId === workspaceId && tab.sessionId === session.id,
    );
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }

    seq.current += 1;
    const tab: Tab = {
      id: `tab-${session.id}-${seq.current}`,
      kind: session.kind,
      workspaceId,
      sessionId: session.id,
      titleKey: session.titleKey,
      title: session.title,
      command: session.command,
      layout: createPane({
        kind: session.kind,
        sessionId: session.id,
        titleKey: session.titleKey,
        title: session.title,
        command: session.command,
      }),
    };
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
  };

  /**
   * Opens a file in the large files sidebar (never as a main tab): it joins
   * that sidebar's tab strip, becomes its active file, and the sidebar is
   * shown so the viewer is visible even when opened from a chat link.
   */
  const openFile = (workspaceId: string, path: string, line?: number) => {
    setActiveWorkspaceId(workspaceId);
    setFilesOpen(true);
    setOpenFiles((current) => {
      const existing = current.find(
        (file) => file.workspaceId === workspaceId && file.path === path,
      );
      if (existing) {
        return line && line !== existing.line
          ? current.map((file) =>
              file.workspaceId === workspaceId && file.path === path
                ? { ...file, line }
                : file,
            )
          : current;
      }
      return [...current, { workspaceId, path, line }];
    });
    setActiveFilePaths((current) => ({ ...current, [workspaceId]: path }));
  };

  const activateFile = (workspaceId: string, path: string) => {
    setActiveFilePaths((current) => ({ ...current, [workspaceId]: path }));
  };

  const closeFile = (workspaceId: string, path: string) => {
    const remaining = openFiles.filter(
      (file) =>
        !(file.workspaceId === workspaceId && file.path === path),
    );
    setOpenFiles(remaining);
    setActiveFilePaths((current) => {
      if (current[workspaceId] !== path) return current;
      const siblings = remaining.filter(
        (file) => file.workspaceId === workspaceId,
      );
      const next = { ...current };
      const fallback = siblings[siblings.length - 1];
      if (fallback) next[workspaceId] = fallback.path;
      else delete next[workspaceId];
      return next;
    });
  };

  // Edit blocks in the chat dispatch this instead of reaching into the shell.
  useEffect(() => {
    const onOpenFile = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; line?: number }>)
        .detail;
      const path = detail?.path?.trim();
      if (!path) return;
      openFile(activeWorkspaceId, path, detail?.line);
    };

    window.addEventListener("cersei:open-file", onOpenFile);
    return () => window.removeEventListener("cersei:open-file", onOpenFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspaceId]);

  const createSession = (kind: "chat" | "terminal") => {
    const workspace = activeWorkspace ?? workspaces[0];
    if (!workspace) return;

    seq.current += 1;
    const sessionId = `${kind}-${Date.now()}-${seq.current}`;
    const titleKey = kind === "chat" ? "session.new" : "session.newTerminal";
    const session: WorkspaceSession = {
      id: sessionId,
      kind,
      titleKey,
      running: kind === "terminal",
    };

    setWorkspaces((current) =>
      current.map((entry) =>
        entry.id === workspace.id
          ? { ...entry, sessions: [...entry.sessions, session] }
          : entry,
      ),
    );

    const tab: Tab = {
      id: `tab-${sessionId}`,
      kind,
      workspaceId: workspace.id,
      sessionId,
      titleKey,
      layout: createPane({
        kind,
        sessionId,
        titleKey,
        agentId: kind === "chat" ? lastAgentId : undefined,
      }),
    };
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
    setActiveWorkspaceId(workspace.id);
    logEvent("info", "app", `opened a ${kind} tab`);
  };

  const updateLayout = (tabId: string, layout: PaneNode) => {
    const current = tabs.find((tab) => tab.id === tabId);
    if (current?.layout) {
      const before = new Map(
        listPanes(current.layout).map((pane) => [pane.id, pane.agentId]),
      );
      const picked = listPanes(layout).find(
        (pane) =>
          before.has(pane.id) &&
          before.get(pane.id) !== pane.agentId &&
          Boolean(pane.agentId),
      );
      if (picked?.agentId) setLastAgentId(picked.agentId);
    }
    setTabs((current) =>
      current.map((tab) => (tab.id === tabId ? { ...tab, layout } : tab)),
    );
  };

  /** Opens the single run-log tab, focusing it when it already exists. */
  const openLogs = () => {
    const existing = tabs.find((tab) => tab.kind === "logs");
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }

    seq.current += 1;
    const workspace = activeWorkspace ?? workspaces[0];
    const tab: Tab = {
      id: `tab-logs-${Date.now()}-${seq.current}`,
      kind: "logs",
      workspaceId: workspace?.id ?? "",
      titleKey: "logs.title",
      title: t("logs.title"),
    };
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
    logEvent("info", "app", "opened the run log");
  };

  /** Opens the single settings tab, focusing it when it already exists. */
  const openSettings = (section?: SettingsTab) => {
    const existing = tabs.find((tab) => tab.kind === "settings");
    if (existing) {
      setTabs((current) =>
        current.map((tab) =>
          tab.id === existing.id
            ? { ...tab, section: section ?? tab.section ?? "general" }
            : tab,
        ),
      );
      setActiveTabId(existing.id);
      setActiveWorkspaceId(existing.workspaceId);
      return;
    }

    seq.current += 1;
    const workspace = activeWorkspace ?? workspaces[0];
    const tab: Tab = {
      id: `tab-settings-${Date.now()}-${seq.current}`,
      kind: "settings",
      workspaceId: workspace?.id ?? "",
      titleKey: "settings.title",
      section: section ?? "general",
    };
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
    if (workspace) setActiveWorkspaceId(workspace.id);
    logEvent("info", "app", "opened settings");
  };

  // The title bar, the palette and the onboarding screen ask the shell to open
  // settings; they do not render the settings UI themselves.
  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: string }>).detail;
      openSettings(detail?.tab as SettingsTab | undefined);
    };
    window.addEventListener("cersei:open-settings", onOpenSettings);
    return () =>
      window.removeEventListener("cersei:open-settings", onOpenSettings);
  });

  // A chat pane reports its first user message so the tab gets a short title
  // derived from the task, opencode-style, instead of "New session".
  useEffect(() => {
    const onFirstMessage = (event: Event) => {
      const detail = (event as CustomEvent<{ paneId?: string; text?: string }>)
        .detail;
      const paneId = detail?.paneId?.trim();
      const text = detail?.text?.trim();
      if (!paneId || !text) return;

      const tab = tabs.find(
        (entry) =>
          entry.layout && listPanes(entry.layout).some((pane) => pane.id === paneId),
      );
      if (!tab?.sessionId || tab.title) return;

      renameWorkspaceSession(
        tab.workspaceId,
        tab.sessionId,
        smartChatTitle(text, t("chat.newTitle")),
      );
    };

    window.addEventListener("cersei:chat-first-message", onFirstMessage);
    return () =>
      window.removeEventListener("cersei:chat-first-message", onFirstMessage);
  });

  /** Rebuilds one workspace tree from disk, including git status dots. */
  const loadTree = async (workspaceId: string, path: string) => {
    if (!isNativeFs || isVirtualPath(path)) return;
    try {
      const [listing, status] = await Promise.all([
        fsList(path),
        gitStatus(path).catch(() => ({ branch: "", entries: [] })),
      ]);

      const statuses = new Map(
        status.entries.map((entry) => [entry.path, entry.status] as const),
      );
      setTrees((current) => ({
        ...current,
        [workspaceId]: toFileNodes(listing.entries, statuses),
      }));

      if (status.branch) {
        setWorkspaces((current) =>
          current.map((workspace) =>
            workspace.id === workspaceId && workspace.branch !== status.branch
              ? { ...workspace, branch: status.branch }
              : workspace,
          ),
        );
      }
    } catch {
      // Keep the current tree: a folder that vanished should not blank it.
    }
  };

  // Opening a tab from a disk workspace refreshes its tree once per switch.
  useEffect(() => {
    if (!activeWorkspace) return;
    void loadTree(activeWorkspace.id, activeWorkspace.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspace?.id, activeWorkspace?.path]);

  // The agent (or a checkpoint restore) can rewrite files behind the tree.
  useEffect(() => {
    const onChanged = () => {
      if (activeWorkspace) {
        void loadTree(activeWorkspace.id, activeWorkspace.path);
      }
    };
    window.addEventListener("cersei:files-changed", onChanged);
    return () => window.removeEventListener("cersei:files-changed", onChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspace?.id, activeWorkspace?.path]);

  const handleOpenProject = (project: OpenProjectRequest) => {
    setOpenProjectOpen(false);
    rememberProject({ path: project.path, name: project.name });

    const normalized = (value: string) =>
      value.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();

    const existing = workspaces.find(
      (workspace) => normalized(workspace.path) === normalized(project.path),
    );
    if (existing) {
      setActiveWorkspaceId(existing.id);
      setFilesOpen(true);
      void loadTree(existing.id, existing.path);
      return;
    }

    const initials =
      project.name
        .split(/[\s._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join("") || "PR";

    const workspace: Workspace = {
      id: `disk-${Date.now()}`,
      name: project.name,
      path: project.path,
      branch: "",
      initials,
      sessions: [],
    };

    setWorkspaces((current) => [...current, workspace]);
    setActiveWorkspaceId(workspace.id);
    setFilesOpen(true);
    setWorkspacesOpen(true);

    const listing = project.listing;
    setTrees((current) => ({
      ...current,
      [workspace.id]: listing ? toFileNodes(listing.entries) : [],
    }));

    // The first paint has no git dots; this fills them and the branch name.
    if (listing) void loadTree(workspace.id, project.path);
  };

  /** Native folder picker; the manual dialog stays for the browser preview. */
  const newWorkspace = async () => {
    const picked = await pickFolder(t("project.open"));
    if (!picked) {
      if (!isNativeFs) setOpenProjectOpen(true);
      return;
    }
    try {
      const listing = await fsList(picked);
      handleOpenProject({ path: listing.root, name: listing.name, listing });
    } catch {
      logEvent("error", "app", "could not open the selected folder");
      setOpenProjectOpen(true);
    }
  };

  /** Opens a saved transcript in a new chat tab and restores its messages. */
  const resumeSession = async (entry: SessionEntry) => {
    const workspace = activeWorkspace ?? workspaces[0];
    if (!workspace) return;

    // Compare by the id the pane actually talks to the runtime with, not by the
    // tab id: a live chat stores a `chat-…` id on the tab but writes its
    // transcript under `agent-<paneId>`, so resuming it must focus that tab
    // instead of opening a second pane on the same session.
    const open = tabs.find(
      (tab) =>
        tab.kind === "chat" &&
        Boolean(tab.layout) &&
        listPanes(tab.layout as PaneNode).some((pane) =>
          paneMatchesSession(pane, entry),
        ),
    );
    if (open) {
      setActiveTabId(open.id);
      setActiveWorkspaceId(open.workspaceId);
      return;
    }

    const title = entry.title || entry.preview || t("sessions.untitled");

    // Preview sessions live in a transcript snapshot keyed by pane id; reusing
    // that id reopens the same conversation instead of copying it.
    const pane: PaneNode =
      entry.source === "local" && entry.paneId
        ? {
            type: "leaf",
            id: entry.paneId,
            kind: "chat",
            sessionId: entry.id,
            title,
          }
        : createPane({
            kind: "chat",
            sessionId: entry.id,
            title,
          });

    // Native sessions restore from JSONL, so the new pane needs the history
    // written into its snapshot before the first paint.
    if (entry.source === "native") {
      const messages = await loadResumeMessages(entry);
      if (messages.length > 0) {
        writeChatSnapshot(pane.id, {
          messages,
          tasks: [],
          agentId: "general",
          modelId: entry.model,
        });
      }
    }

    seq.current += 1;
    const tab: Tab = {
      id: `tab-${entry.id}-${seq.current}`,
      kind: "chat",
      workspaceId: workspace.id,
      sessionId: entry.id,
      title,
      layout: pane,
    };

    setWorkspaces((current) =>
      current.map((item) =>
        item.id === workspace.id
          ? {
              ...item,
              sessions: item.sessions.some((session) => session.id === entry.id)
                ? item.sessions.map((session) =>
                    session.id === entry.id ? { ...session, title } : session,
                  )
                : [
                    ...item.sessions,
                    {
                      id: entry.id,
                      kind: "chat" as const,
                      titleKey: "session.new" as const,
                      title,
                    },
                  ],
            }
          : item,
      ),
    );
    setTabs((current) => [...current, tab]);
    setActiveTabId(tab.id);
    setActiveWorkspaceId(workspace.id);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // The power-saver toggle is global, including while typing a prompt.
      if (matchesShortcut(event, shortcuts.powerSaver)) {
        event.preventDefault();
        togglePowerSaver();
        return;
      }

      const target =
        event.target instanceof HTMLElement ? event.target : null;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }

      if (matchesShortcut(event, shortcuts.newChat)) {
        event.preventDefault();
        createSession("chat");
        return;
      }
      if (matchesShortcut(event, shortcuts.newTerminal)) {
        event.preventDefault();
        createSession("terminal");
        return;
      }
      if (activeTabId && matchesShortcut(event, shortcuts.closeTab)) {
        event.preventDefault();
        closeTab(activeTabId);
        return;
      }
      if (matchesShortcut(event, shortcuts.toggleSidebar)) {
        event.preventDefault();
        setWorkspacesOpen((current) => !current);
        return;
      }
      if (matchesShortcut(event, shortcuts.toggleTheme)) {
        event.preventDefault();
        setTheme(theme === "dark" ? "light" : "dark");
        return;
      }
      if (matchesShortcut(event, shortcuts.settings)) {
        event.preventDefault();
        window.dispatchEvent(new Event("cersei:open-settings"));
        return;
      }
      if (matchesShortcut(event, shortcuts.commandPalette)) {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (powerSaver && event.key === "Escape") {
        event.preventDefault();
        togglePowerSaver();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const workspaceTrees = activeWorkspace
    ? (trees[activeWorkspace.id] ?? [])
    : [];

  const dismissOnboarding = () => {
    setOnboardingOpen(false);
    try {
      window.localStorage.setItem("cersei-onboarded", "1");
    } catch {
      /* private mode: ask again next launch */
    }
  };

  const paletteActions: PaletteAction[] = [
    {
      id: "open-project",
      label: t("command.openProject"),
      icon: <FolderOpen className="size-3" />,
      run: () => void newWorkspace(),
    },
    {
      id: "sessions",
      label: t("sessions.title"),
      icon: <ClockCounterClockwise className="size-3" />,
      run: () => setSessionsOpen(true),
    },
    {
      id: "logs",
      label: t("logs.title"),
      icon: <Scroll className="size-3" />,
      run: openLogs,
    },
    {
      id: "new-chat",
      label: t("command.newChat"),
      hint: shortcuts.newChat,
      icon: <ChatCircleDots className="size-3" />,
      run: () => createSession("chat"),
    },
    {
      id: "new-terminal",
      label: t("command.newTerminal"),
      hint: shortcuts.newTerminal,
      icon: <TerminalWindow className="size-3" />,
      run: () => createSession("terminal"),
    },
    {
      id: "toggle-workspaces",
      label: t("command.toggleWorkspaces"),
      hint: shortcuts.toggleSidebar,
      icon: <SidebarSimple className="size-3" />,
      run: () => setWorkspacesOpen((current) => !current),
    },
    {
      id: "toggle-files",
      label: t("command.toggleFiles"),
      icon: <Files className="size-3" />,
      run: () => setFilesOpen((current) => !current),
    },
    {
      id: "toggle-theme",
      label: t("command.toggleTheme"),
      hint: shortcuts.toggleTheme,
      icon: <Moon className="size-3" />,
      run: () => setTheme(theme === "dark" ? "light" : "dark"),
    },
    {
      id: "power-saver",
      label: t(powerSaver ? "power.exit" : "power.enter"),
      hint: shortcuts.powerSaver,
      icon: <BatteryCharging className="size-3" />,
      run: togglePowerSaver,
    },
    {
      id: "settings",
      label: t("command.settings"),
      hint: shortcuts.settings,
      icon: <GearSix className="size-3" />,
      run: () => window.dispatchEvent(new Event("cersei:open-settings")),
    },
    ...(activeTabId
      ? [
          {
            id: "close-tab",
            label: t("command.closeTab"),
            hint: shortcuts.closeTab,
            icon: <X className="size-3" />,
            run: () => closeTab(activeTabId),
          },
        ]
      : []),
  ];

  const scale = Math.round(zoom * 100) / 100;
  const scaled = !native && scale !== 1;

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-background">
      <div
        className={
          (scaled
            ? "app-surface absolute flex flex-col overflow-hidden bg-background text-foreground"
            : "app-surface flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground") +
          (powerSaver ? " power-saver" : "")
        }
        style={
          scaled
            ? {
                top: 0,
                ...(isRTL ? { right: 0 } : { left: 0 }),
                width: `${100 / scale}%`,
                height: `${100 / scale}%`,
                transform: `scale(${scale})`,
                transformOrigin: isRTL ? "top right" : "top left",
              }
            : undefined
        }
      >
        {!powerSaver ? (
          <TitleBar
            workspacesOpen={workspacesOpen}
            filesOpen={filesOpen}
            onToggleWorkspaces={() => setWorkspacesOpen((current) => !current)}
            onToggleFiles={() => setFilesOpen((current) => !current)}
            filesAvailable={Boolean(activeWorkspace)}
            tabs={tabs}
            activeTabId={activeTabId}
            onActivateTab={activateTab}
            onCloseTab={closeTab}
            onCloseTabs={closeTabs}
            onNewChat={() => createSession("chat")}
            onNewTerminal={() => createSession("terminal")}
          />
        ) : (
          // The window chrome is hidden in power saver, so a thin strip keeps
          // the desktop window draggable from the top edge.
          <div
            data-tauri-drag-region
            aria-hidden="true"
            className="absolute inset-x-0 top-0 z-[126] h-1.5 cursor-grab"
          />
        )}

        {!online ? (
          <div
            role="status"
            className="flex shrink-0 items-center justify-center gap-1.5 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[calc(10.5px*var(--font-scale))] text-amber-700 dark:text-amber-300"
          >
            {t("app.offline")}
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          {!powerSaver && workspacesOpen && (
            <WorkspaceSidebar
              workspaces={workspaces}
              activeWorkspaceId={activeWorkspaceId}
              activeTabWorkspaceId={activeTab?.workspaceId}
              activeSessionId={activeTab?.sessionId}
              onSelectWorkspace={setActiveWorkspaceId}
              onOpenSession={openSession}
              onNewWorkspace={() => void newWorkspace()}
              onRenameWorkspace={renameWorkspace}
              onRemoveWorkspace={removeWorkspace}
              onRenameSession={renameWorkspaceSession}
              onDeleteSession={deleteWorkspaceSession}
            />
          )}

          <main className="flex min-w-0 flex-1 flex-col bg-background">
          <div className="relative min-h-0 flex-1">
            {tabs.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                <div className="grid size-11 place-items-center rounded-xl border border-border bg-card text-muted-foreground">
                  <TerminalWindow weight="regular" className="size-5" />
                </div>
                <h2 className="mt-3.5 text-[calc(15px*var(--font-scale))] font-semibold">
                  {t("tabs.emptyTitle")}
                </h2>
                <p className="mt-1.5 max-w-sm text-[calc(12.5px*var(--font-scale))] leading-6 text-muted-foreground">
                  {t("tabs.emptyDesc")}
                </p>
                <div className="mt-4 flex items-center gap-2">
                  {workspaces.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => void newWorkspace()}
                      className="flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-[calc(11.5px*var(--font-scale))] font-medium text-background transition-opacity hover:opacity-90"
                    >
                      <FolderOpen weight="regular" className="size-3.5" />
                      {t("project.open")}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => createSession("chat")}
                        className="flex h-8 items-center gap-1.5 rounded-md bg-foreground px-3 text-[calc(11.5px*var(--font-scale))] font-medium text-background transition-opacity hover:opacity-90"
                      >
                        <Plus weight="bold" className="size-3" />
                        {t("tabs.newChat")}
                      </button>
                      <button
                        type="button"
                        onClick={() => createSession("terminal")}
                        className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-[calc(11.5px*var(--font-scale))] font-medium transition-colors hover:bg-muted"
                      >
                        <TerminalWindow weight="regular" className="size-3.5" />
                        {t("tabs.newTerminal")}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              tabs.map((tab) => {
                const visible = tab.id === activeTabId;
                return (
                  <section
                    key={tab.id}
                    className={cn(
                      "absolute inset-0 min-h-0 flex-col",
                      visible ? "flex" : "hidden",
                    )}
                  >
                    <Suspense
                      fallback={
                        <div className="grid h-full place-items-center text-[calc(12px*var(--font-scale))] text-muted-foreground">
                          {t("chat.working")}
                        </div>
                      }
                    >
                      {tab.kind === "logs" ? <LogsView /> : null}

                      {tab.kind === "settings" ? (
                        <SettingsPage
                          workspacePath={pathFor(tab.workspaceId)}
                          section={tab.section}
                          onClose={() => closeTab(tab.id)}
                        />
                      ) : null}

                      {tab.kind !== "logs" &&
                      tab.kind !== "settings" &&
                      tab.layout ? (
                        <PaneLayout
                          layout={tab.layout}
                          workspacePath={pathFor(tab.workspaceId)}
                          onChange={(layout) => updateLayout(tab.id, layout)}
                          minimal={powerSaver}
                          workspaces={workspaces.map((workspace) => ({
                            id: workspace.id,
                            name: workspace.name,
                          }))}
                          activeWorkspaceId={activeWorkspaceId}
                          onWorkspaceChange={setActiveWorkspaceId}
                          onNewWorkspace={() => void newWorkspace()}
                        />
                      ) : null}
                    </Suspense>
                  </section>
                );
              })
            )}
          </div>
        </main>

          {/* The one large files sidebar, opposite the workspaces sidebar:
              tree on top, its own open-file tabs, and the viewer below. It
              stays mounted (hidden) while closed so open files keep their
              editor state, like the old hidden main tabs did. */}
          {!powerSaver && activeWorkspace && (
            <div className={filesOpen ? "flex min-h-0 shrink-0" : "hidden"}>
            <FileTreeSidebar
              workspace={activeWorkspace}
              nodes={workspaceTrees}
              activePath={activeOpenFile?.path}
              openFiles={workspaceOpenFiles}
              onOpenFile={openFile}
              width={filesWidth}
              onWidthChange={setFilesWidth}
              treeWidth={filesTreeWidth}
              onTreeWidthChange={setFilesTreeWidth}
              workspacePath={activeWorkspace.path}
              onActivateFile={(path) =>
                activateFile(activeWorkspace.id, path)
              }
              onCloseFile={(path) => closeFile(activeWorkspace.id, path)}
              onRefresh={() =>
                void loadTree(activeWorkspace.id, activeWorkspace.path)
              }
            >
              <Suspense
                fallback={
                  <div className="grid h-full place-items-center text-[calc(12px*var(--font-scale))] text-muted-foreground">
                    {t("chat.working")}
                  </div>
                }
              >
                {openFiles.map((file) => {
                  const visible =
                    activeOpenFile?.workspaceId === file.workspaceId &&
                    activeOpenFile?.path === file.path;
                  return (
                    <div
                      key={`${file.workspaceId}:${file.path}`}
                      className={cn(
                        "absolute inset-0 min-h-0 flex-col",
                        visible ? "flex" : "hidden",
                      )}
                    >
                      <FileView
                        path={file.path}
                        line={file.line}
                        workspacePath={pathFor(file.workspaceId)}
                      />
                    </div>
                  );
                })}
              </Suspense>
            </FileTreeSidebar>
            </div>
          )}
        </div>

        {!powerSaver ? (
          <AppFooter
            workspaceName={activeWorkspace?.name}
            workspacePath={activeWorkspace?.path}
            branch={activeWorkspace?.branch}
            status={chatStatus}
            onOpenSessions={() => setSessionsOpen(true)}
            onOpenLogs={openLogs}
            onOpenSettings={() =>
              window.dispatchEvent(new Event("cersei:open-settings"))
            }
            onTogglePowerSaver={togglePowerSaver}
          />
        ) : null}

        {sessionsOpen ? (
          <Suspense fallback={null}>
            <SessionsDialog
              open
              onClose={() => setSessionsOpen(false)}
              onResume={resumeSession}
              onDelete={deleteSavedSession}
            />
          </Suspense>
        ) : null}

        <OpenProjectDialog
          open={openProjectOpen}
          onClose={() => setOpenProjectOpen(false)}
          onOpen={handleOpenProject}
        />

        <Onboarding
          open={onboardingOpen}
          workspaces={workspaces.map((workspace) => ({
            id: workspace.id,
            name: workspace.name,
            path: workspace.path,
          }))}
          activeWorkspaceId={activeWorkspaceId}
          onSelectWorkspace={setActiveWorkspaceId}
          onOpenProject={() => {
            dismissOnboarding();
            void newWorkspace();
          }}
          onOpenProviders={() =>
            window.dispatchEvent(
              new CustomEvent("cersei:open-settings", {
                detail: { tab: "providers" },
              }),
            )
          }
          onClose={dismissOnboarding}
        />

        <ToastHost />

        <CommandPalette
          open={paletteOpen}
          actions={paletteActions}
          onClose={() => setPaletteOpen(false)}
        />

        {powerSaver ? (
          <button
            type="button"
            onClick={togglePowerSaver}
            title={t("power.hint", { shortcut: shortcuts.powerSaver })}
            className="fixed start-1/2 top-1 z-[95] flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-border/60 bg-popover/80 px-2 py-1 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground opacity-0 shadow-sm backdrop-blur transition-opacity hover:opacity-100 focus-visible:opacity-100"
          >
            <BatteryCharging className="size-3" />
            {t("power.exit")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <SettingsProvider>
        <PreferencesProvider>
          <I18nProvider>
            <AppErrorBoundary>
              <Shell />
            </AppErrorBoundary>
          </I18nProvider>
        </PreferencesProvider>
      </SettingsProvider>
    </ThemeProvider>
  );
}
