import type { PaneNode } from "@/lib/panes";
import type { OpenFile, Tab } from "@/lib/tabs";
import type { Workspace, WorkspaceSession } from "@/lib/workspaces";

/**
 * Tabs, split layouts, workspaces and the active selection survive a webview
 * reload (and an app restart) through localStorage. Everything here is plain
 * JSON, so the stored value is validated before it is trusted. Files opened
 * in the files sidebar are stored separately from the main tabs.
 */
export type StoredLayout = {
  tabs: Tab[];
  workspaces: Workspace[];
  activeTabId: string | null;
  activeWorkspaceId: string;
  workspacesOpen: boolean;
  filesOpen: boolean;
  /** Files open in the files sidebar, across workspaces. */
  openFiles: OpenFile[];
  /** Active open-file path per workspace id. */
  activeFilePaths: Record<string, string>;
  /** Width of the large files sidebar in pixels. */
  filesWidth: number;
  /** Width of the file-tree column inside the files sidebar, in pixels. */
  filesTreeWidth: number;
};

/** Width bounds for the large files sidebar (dragged from its side edge). */
export const FILES_WIDTH_MIN = 320;
export const FILES_WIDTH_MAX = 900;
export const FILES_WIDTH_DEFAULT = 440;

export function clampFilesWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return FILES_WIDTH_DEFAULT;
  }
  return Math.min(
    FILES_WIDTH_MAX,
    Math.max(FILES_WIDTH_MIN, Math.round(value)),
  );
}

/** Width bounds for the file-tree column inside the files sidebar. */
export const FILES_TREE_WIDTH_MIN = 140;
export const FILES_TREE_WIDTH_MAX = 360;
export const FILES_TREE_WIDTH_DEFAULT = 208;

export function clampFilesTreeWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return FILES_TREE_WIDTH_DEFAULT;
  }
  return Math.min(
    FILES_TREE_WIDTH_MAX,
    Math.max(FILES_TREE_WIDTH_MIN, Math.round(value)),
  );
}

const STORAGE_KEY = "cersei-layout";
const MAX_DEPTH = 12;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object";

function isPaneNode(value: unknown, depth = 0): value is PaneNode {
  if (!isRecord(value) || depth > MAX_DEPTH) return false;

  if (value.type === "leaf") {
    return (
      typeof value.id === "string" &&
      (value.kind === "chat" || value.kind === "terminal")
    );
  }

  if (value.type === "split") {
    const children = value.children;
    if (
      typeof value.id !== "string" ||
      (value.orientation !== "row" && value.orientation !== "column") ||
      !Array.isArray(children) ||
      children.length === 0 ||
      !children.every((child) => isPaneNode(child, depth + 1))
    ) {
      return false;
    }
    if (value.sizes === undefined) return true;
    return (
      Array.isArray(value.sizes) &&
      value.sizes.length === children.length &&
      value.sizes.every((size) => typeof size === "number" && size > 0)
    );
  }

  return false;
}

/** Tabs as stored by older builds, where files were main tabs too. */
type LegacyFileTab = {
  id: string;
  kind: "file";
  workspaceId: string;
  path: string;
  line?: number;
};

function isLegacyTab(value: unknown): value is Tab | LegacyFileTab {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== "string" ||
    typeof value.workspaceId !== "string" ||
    (value.kind !== "chat" &&
      value.kind !== "terminal" &&
      value.kind !== "file" &&
      value.kind !== "logs" &&
      value.kind !== "settings")
  ) {
    return false;
  }

  // The run log has no panes and no payload; its title is derived.
  if (value.kind === "logs") return true;

  if (value.kind === "settings") {
    return value.section === undefined || typeof value.section === "string";
  }

  if (value.kind === "file") {
    return (
      typeof value.path === "string" &&
      value.path.length > 0 &&
      (value.line === undefined ||
        (typeof value.line === "number" && value.line > 0))
    );
  }

  return typeof value.sessionId === "string" && isPaneNode(value.layout);
}

function isOpenFile(value: unknown): value is OpenFile {
  return (
    isRecord(value) &&
    typeof value.workspaceId === "string" &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    (value.line === undefined ||
      (typeof value.line === "number" && value.line > 0))
  );
}

function isActiveFilePaths(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

function isSession(value: unknown): value is WorkspaceSession {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    (value.kind === "chat" || value.kind === "terminal") &&
    typeof value.titleKey === "string"
  );
}

function isWorkspace(value: unknown): value is Workspace {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.path === "string" &&
    typeof value.branch === "string" &&
    typeof value.initials === "string" &&
    Array.isArray(value.sessions) &&
    value.sessions.every(isSession)
  );
}

export function loadLayout(): StoredLayout | null {
  if (typeof window === "undefined") return null;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;

    const storedTabs = Array.isArray(parsed.tabs)
      ? parsed.tabs.filter(isLegacyTab)
      : [];
    // Older builds stored files as main tabs; migrate them into the files
    // sidebar's open-file list instead of dropping them.
    const legacyFiles = storedTabs.filter(
      (tab): tab is LegacyFileTab => tab.kind === "file",
    );
    const tabs = storedTabs.filter((tab): tab is Tab => tab.kind !== "file");
    const workspaces = Array.isArray(parsed.workspaces)
      ? parsed.workspaces.filter(isWorkspace)
      : [];

    // A stored empty tab list is meaningful (the user closed everything), but a
    // corrupt workspace list must not leave tabs pointing at nothing.
    if (workspaces.length === 0) return null;

    const activeTabId =
      typeof parsed.activeTabId === "string" &&
      tabs.some((tab) => tab.id === parsed.activeTabId)
        ? parsed.activeTabId
        : (tabs[0]?.id ?? null);

    const activeWorkspaceId =
      typeof parsed.activeWorkspaceId === "string" &&
      workspaces.some((workspace) => workspace.id === parsed.activeWorkspaceId)
        ? parsed.activeWorkspaceId
        : workspaces[0].id;

    const workspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    const storedOpenFiles = Array.isArray(parsed.openFiles)
      ? parsed.openFiles.filter(isOpenFile)
      : [];
    const openFiles = (
      storedOpenFiles.length > 0
        ? storedOpenFiles
        : legacyFiles.map((tab) => ({
            workspaceId: tab.workspaceId,
            path: tab.path,
            line: tab.line,
          }))
    ).filter((file) => workspaceIds.has(file.workspaceId));

    const activeFilePaths: Record<string, string> = {};
    if (isActiveFilePaths(parsed.activeFilePaths)) {
      for (const [workspaceId, path] of Object.entries(
        parsed.activeFilePaths,
      )) {
        if (
          workspaceIds.has(workspaceId) &&
          openFiles.some(
            (file) => file.workspaceId === workspaceId && file.path === path,
          )
        ) {
          activeFilePaths[workspaceId] = path;
        }
      }
    }
    // A legacy active file tab becomes its workspace's active open file.
    const legacyActive = legacyFiles.find(
      (tab) => tab.id === parsed.activeTabId,
    );
    if (legacyActive && !activeFilePaths[legacyActive.workspaceId]) {
      activeFilePaths[legacyActive.workspaceId] = legacyActive.path;
    }

    return {
      tabs,
      workspaces,
      activeTabId,
      activeWorkspaceId,
      workspacesOpen: parsed.workspacesOpen !== false,
      filesOpen: parsed.filesOpen !== false,
      openFiles,
      activeFilePaths,
      filesWidth: clampFilesWidth(parsed.filesWidth),
      filesTreeWidth: clampFilesTreeWidth(parsed.filesTreeWidth),
    };
  } catch {
    return null;
  }
}

export function saveLayout(state: StoredLayout) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* quota or privacy mode: the session simply is not restored */
  }
}

/* ------------------------------------------------------------------ */
/* Composer drafts                                                     */
/* ------------------------------------------------------------------ */

const DRAFT_KEY = "cersei-drafts";

function readDrafts(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const drafts: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") drafts[key] = value;
    }
    return drafts;
  } catch {
    return {};
  }
}

function writeDrafts(drafts: Record<string, string>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
  } catch {
    /* ignore */
  }
}

export function readDraft(key: string): string {
  return readDrafts()[key] ?? "";
}

/** Empty text removes the entry so sent messages leave no residue behind. */
export function writeDraft(key: string, value: string) {
  if (typeof window === "undefined") return;
  const drafts = readDrafts();
  if (!value) {
    if (!(key in drafts)) return;
    delete drafts[key];
  } else {
    if (drafts[key] === value) return;
    drafts[key] = value;
  }
  writeDrafts(drafts);
}
