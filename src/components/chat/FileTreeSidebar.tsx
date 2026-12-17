import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowsClockwise,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  Folders,
  Folder,
  FolderOpen,
  GitBranch,
  GitDiff,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { FileIcon } from "@/components/chat/FileIcon";
import { basename, countFiles, type FileNode, type Workspace } from "@/lib/workspaces";
import type { OpenFile } from "@/lib/tabs";
import { fsRead, gitDiff, gitStatus, isNativeFs, joinPath, type GitEntry } from "@/lib/fs";
import {
  highlightSegments,
  hljsLanguageForPath,
  loadHighlighter,
  type CodeSegment,
} from "@/lib/code-highlight";
import { parseUnifiedDiff } from "@/lib/text-diff";
import {
  clampFilesTreeWidth,
  clampFilesWidth,
  FILES_TREE_WIDTH_DEFAULT,
  FILES_TREE_WIDTH_MAX,
  FILES_TREE_WIDTH_MIN,
  FILES_WIDTH_DEFAULT,
} from "@/lib/session-layout";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type FileTreeSidebarProps = {
  workspace: Workspace | undefined;
  nodes: FileNode[];
  /** Path of the active open file in this workspace, if any. */
  activePath?: string;
  /** Files open in this sidebar (this workspace only). */
  openFiles: OpenFile[];
  onOpenFile: (workspaceId: string, path: string) => void;
  onActivateFile: (path: string) => void;
  onCloseFile: (path: string) => void;
  /** Current sidebar width in pixels; dragged from the side edge. */
  width: number;
  onWidthChange: (width: number) => void;
  /** Current tree-column width in pixels; dragged from its divider. */
  treeWidth: number;
  onTreeWidthChange: (width: number) => void;
  /** Workspace root on disk; enables the footer's Git change review. */
  workspacePath?: string;
  /** Viewer for the active open file, rendered beside the tree. */
  children?: ReactNode;
  /** Re-reads the tree from disk; omitted for seeded preview workspaces. */
  onRefresh?: () => void;
};

function collectFolders(nodes: FileNode[], result: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === "folder") {
      result.push(node.path);
      collectFolders(node.children ?? [], result);
    }
  }
  return result;
}

function matches(node: FileNode, query: string): FileNode | null {
  if (node.type === "file") {
    return node.path.toLowerCase().includes(query) ? node : null;
  }

  const children = (node.children ?? [])
    .map((child) => matches(child, query))
    .filter((child): child is FileNode => child !== null);

  if (children.length === 0) return null;
  return { ...node, children };
}

function filterTree(nodes: FileNode[], query: string): FileNode[] {
  return nodes
    .map((node) => matches(node, query))
    .filter((node): node is FileNode => node !== null);
}

/**
 * The one large files sidebar, on the side opposite the workspaces sidebar.
 * Inside it the file tree is a collapsible side column that starts on the
 * same top line as the open-files tab strip; the viewer beside it shows the
 * active file, or — when the footer's changes tab is on — the modified
 * files side by side (before/after).
 */
export function FileTreeSidebar({
  workspace,
  nodes,
  activePath,
  openFiles,
  onOpenFile,
  onActivateFile,
  onCloseFile,
  width,
  onWidthChange,
  treeWidth,
  onTreeWidthChange,
  workspacePath,
  children,
  onRefresh,
}: FileTreeSidebarProps) {
  const { t, isRTL } = useI18n();
  const [search, setSearch] = useState("");
  const [treeOpen, setTreeOpen] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(collectFolders(nodes)),
  );

  const query = search.trim().toLowerCase();
  const hasActiveFile = Boolean(activePath);

  useEffect(() => {
    setExpanded(new Set(collectFolders(nodes)));
    setSearch("");
  }, [workspace?.id, nodes]);

  const filtered = useMemo(
    () => (query ? filterTree(nodes, query) : nodes),
    [nodes, query],
  );

  const forceOpen = Boolean(query);
  const total = countFiles(nodes);

  /* ---------------------------------------------------------------- */
  /* Side-edge resize: drag the inner edge to grow/shrink this sidebar */
  /* ---------------------------------------------------------------- */

  const startResize = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const onMove = (move: PointerEvent) => {
      const dx = move.clientX - startX;
      onWidthChange(clampFilesWidth(startWidth + (isRTL ? dx : -dx)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };

  /** Drag the divider between the tree column and the viewer. */
  const startTreeResize = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startTreeWidth = treeWidth;
    const onMove = (move: PointerEvent) => {
      const dx = move.clientX - startX;
      onTreeWidthChange(
        clampFilesTreeWidth(startTreeWidth + (isRTL ? -dx : dx)),
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };

  /* ---------------------------------------------------------------- */
  /* Footer changes tab: modified files, before/after side by side     */
  /* ---------------------------------------------------------------- */

  const [changesOpen, setChangesOpen] = useState(false);
  const [modifiedFiles, setModifiedFiles] = useState<GitEntry[]>([]);
  const [selectedChangePath, setSelectedChangePath] = useState<string | null>(
    null,
  );
  const [diffText, setDiffText] = useState("");
  const [diffTruncated, setDiffTruncated] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffReloadKey, setDiffReloadKey] = useState(0);
  const [currentHunk, setCurrentHunk] = useState(0);
  const [coloredCells, setColoredCells] = useState<Map<string, CodeSegment[]> | null>(
    null,
  );
  const hunkRefs = useRef<(HTMLDivElement | null)[]>([]);

  const split = useMemo(() => parseUnifiedDiff(diffText), [diffText]);

  const canUseGit =
    Boolean(workspace) &&
    Boolean(workspacePath) &&
    !workspacePath?.startsWith("~") &&
    isNativeFs;

  // The diff on display: the selected changed file while the changes tab is
  // on, otherwise the active open file (for the footer stats).
  const diffTargetPath = changesOpen ? selectedChangePath : (activePath ?? null);
  const selectedChangeIndex = modifiedFiles.findIndex(
    (file) => file.path === selectedChangePath,
  );

  useEffect(() => {
    setCurrentHunk(0);
  }, [diffTargetPath, workspace?.id]);

  useEffect(() => {
    const onChanged = () => setDiffReloadKey((key) => key + 1);
    window.addEventListener("cersei:files-changed", onChanged);
    return () => window.removeEventListener("cersei:files-changed", onChanged);
  }, []);

  // Modified-files list for the changes tab.
  useEffect(() => {
    if (!canUseGit || !workspacePath) {
      setModifiedFiles([]);
      setSelectedChangePath(null);
      return;
    }
    let cancelled = false;
    gitStatus(workspacePath)
      .then((status) => {
        if (!cancelled) setModifiedFiles(status.entries);
      })
      .catch(() => {
        if (!cancelled) setModifiedFiles([]);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace?.id, workspacePath, diffReloadKey]);

  // Keep a valid selection: the active file when it is modified, else first.
  useEffect(() => {
    if (modifiedFiles.length === 0) {
      setSelectedChangePath(null);
      return;
    }
    setSelectedChangePath((current) => {
      if (current && modifiedFiles.some((file) => file.path === current)) {
        return current;
      }
      if (
        activePath &&
        modifiedFiles.some((file) => file.path === activePath)
      ) {
        return activePath;
      }
      return modifiedFiles[0].path;
    });
  }, [modifiedFiles, activePath]);

  // Diff text for the file currently on display.
  useEffect(() => {
    if (!diffTargetPath || !canUseGit || !workspacePath) {
      setDiffText("");
      setDiffTruncated(false);
      setDiffLoading(false);
      return;
    }

    let cancelled = false;
    const root = workspacePath;
    const path = diffTargetPath;
    setDiffLoading(true);

    const load = async () => {
      try {
        let result = await gitDiff(root, path);
        let text = result.text;
        let truncated = result.truncated;
        if (!text.trim()) {
          const staged = await gitDiff(root, path, true).catch(() => null);
          if (staged?.text.trim()) {
            text = staged.text;
            truncated = staged.truncated;
          }
        }
        if (!text.trim() && !cancelled) {
          // Untracked new file: git diff stays empty, so synthesize an
          // all-added diff from the disk content (OpenCode-style review).
          const file = await fsRead(joinPath(root, path)).catch(() => null);
          if (file && !file.binary && !file.truncated && file.content) {
            const lines = file.content.replace(/\n$/, "").split("\n");
            text = [
              `@@ -0,0 +1,${lines.length} @@`,
              ...lines.map((line) => `+${line}`),
            ].join("\n");
          }
        }
        if (!cancelled) {
          setDiffText(text);
          setDiffTruncated(truncated);
        }
      } catch {
        if (!cancelled) setDiffText("");
      } finally {
        if (!cancelled) setDiffLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffTargetPath, workspace?.id, workspacePath, diffReloadKey]);

  /** Jump to a change block (hunk), opening the changes tab if needed. */
  const goToHunk = (index: number) => {
    if (split.hunks.length === 0) return;
    const next = Math.min(Math.max(index, 0), split.hunks.length - 1);
    setTreeOpen(false);
    setChangesOpen(true);
    setCurrentHunk(next);
    hunkRefs.current[next]?.scrollIntoView({ block: "start" });
  };

  /** Activating an open-file tab always leaves the changes view. */
  const activateTab = (path: string) => {
    setChangesOpen(false);
    onActivateFile(path);
  };

  /** Move the changes selection to the neighbouring modified file. */
  const selectChangeFile = (delta: number) => {
    if (modifiedFiles.length === 0) return;
    const next = Math.min(
      Math.max(selectedChangeIndex + delta, 0),
      modifiedFiles.length - 1,
    );
    setSelectedChangePath(modifiedFiles[next].path);
  };

  // Syntax-colour the before/after cells (per line; very large diffs stay
  // tint-only to keep rendering cheap).
  useEffect(() => {
    setColoredCells(null);
    if (
      !changesOpen ||
      !diffTargetPath ||
      split.rows.length === 0 ||
      split.rows.length > 1200
    ) {
      return;
    }
    const lang = hljsLanguageForPath(diffTargetPath);
    if (!lang) return;
    let cancelled = false;
    void loadHighlighter().then((hljs) => {
      if (cancelled || !hljs) return;
      const map = new Map<string, CodeSegment[]>();
      split.rows.forEach((row, index) => {
        if (row.beforeText) {
          const segments = highlightSegments(row.beforeText, lang, hljs);
          if (segments) map.set(`${index}:b`, segments);
        }
        if (row.afterText) {
          const segments = highlightSegments(row.afterText, lang, hljs);
          if (segments) map.set(`${index}:a`, segments);
        }
      });
      setColoredCells(map);
    });
    return () => {
      cancelled = true;
    };
  }, [changesOpen, diffTargetPath, split]);

  const toggleFolder = (path: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (items: FileNode[], depth: number): ReactNode =>
    items.map((node) => {
      if (node.type === "folder") {
        const open = forceOpen || expanded.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              aria-expanded={open}
              className="group flex h-6 w-full items-center gap-1.5 rounded-md pe-1.5 text-start text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              style={{ paddingInlineStart: `${8 + depth * 14}px` }}
            >
              <CaretDown
                weight="bold"
                className={cn(
                  "size-2.5 shrink-0 text-muted-foreground/60 transition-transform",
                  !open && "-rotate-90",
                )}
              />
              {open ? (
                <FolderOpen
                  weight="duotone"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              ) : (
                <Folder
                  weight="duotone"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              )}
              <span className="min-w-0 flex-1 truncate text-[calc(11.5px*var(--font-scale))] leading-4">
                <bdi dir="ltr">{node.name}</bdi>
              </span>
            </button>
            {open ? <div>{renderNodes(node.children ?? [], depth + 1)}</div> : null}
          </div>
        );
      }

      const active = node.path === activePath;
      return (
        <button
          key={node.path}
          type="button"
          onClick={() => workspace && onOpenFile(workspace.id, node.path)}
          title={node.path}
          className={cn(
            "flex h-6 w-full items-center gap-1.5 rounded-md pe-1.5 text-start transition-colors",
            active
              ? "bg-card text-foreground shadow-xs"
              : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
          )}
          style={{ paddingInlineStart: `${8 + depth * 14}px` }}
        >
          <span className="size-2.5 shrink-0" aria-hidden="true" />
          <FileIcon name={node.name} />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[calc(11.5px*var(--font-scale))] leading-4",
              active && "font-medium text-foreground",
              node.status === "modified" && "text-amber-700 dark:text-amber-300",
            )}
          >
            <bdi dir="ltr">{node.name}</bdi>
          </span>
          {node.status ? (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                node.status === "added" ? "bg-emerald-500" : "bg-amber-500",
              )}
              aria-hidden="true"
            />
          ) : null}
        </button>
      );
    });

  const headerButton =
    "grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";

  return (
    <aside
      style={{ width }}
      className="relative flex max-w-[92vw] shrink-0 flex-col border-s border-border/70 bg-sidebar"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={t("sidebar.resizeSidebar")}
        aria-valuemin={320}
        aria-valuemax={900}
        aria-valuenow={width}
        tabIndex={0}
        title={t("sidebar.resizeSidebar")}
        onPointerDown={startResize}
        onDoubleClick={() => onWidthChange(FILES_WIDTH_DEFAULT)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const step = event.key === "ArrowLeft" ? -16 : 16;
          onWidthChange(clampFilesWidth(width + (isRTL ? step : -step)));
        }}
        className="group/handle absolute inset-y-0 start-0 z-20 w-2.5 -translate-x-1/2 cursor-ew-resize touch-none focus-visible:outline-none"
      >
        <span className="absolute inset-y-0 start-1/2 w-[2px] -translate-x-1/2 bg-transparent transition-colors group-hover/handle:bg-ring/70 group-focus-visible/handle:bg-ring/70" />
      </div>

      <div className="flex min-h-0 flex-1">
        {treeOpen ? (
          <div
            style={{ width: treeWidth }}
            className="relative flex shrink-0 flex-col border-e border-border/60"
          >
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t("sidebar.resizeTree")}
              aria-valuemin={FILES_TREE_WIDTH_MIN}
              aria-valuemax={FILES_TREE_WIDTH_MAX}
              aria-valuenow={treeWidth}
              tabIndex={0}
              title={t("sidebar.resizeTree")}
              onPointerDown={startTreeResize}
              onDoubleClick={() => onTreeWidthChange(FILES_TREE_WIDTH_DEFAULT)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const step = event.key === "ArrowLeft" ? -16 : 16;
                onTreeWidthChange(
                  clampFilesTreeWidth(treeWidth + (isRTL ? -step : step)),
                );
              }}
              className="group/treeresize absolute inset-y-0 end-0 z-20 w-2.5 translate-x-1/2 cursor-ew-resize touch-none focus-visible:outline-none rtl:-translate-x-1/2"
            >
              <span className="absolute inset-y-0 start-1/2 w-[2px] -translate-x-1/2 bg-transparent transition-colors group-hover/treeresize:bg-ring/70 group-focus-visible/treeresize:bg-ring/70" />
            </div>
            <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/60 px-2.5">
              <span className="text-[calc(9.5px*var(--font-scale))] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                {t("sidebar.files")}
              </span>
              <span className="font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70">
                {total}
              </span>
              <div className="ms-auto flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setTreeOpen(false)}
                  aria-expanded={true}
                  title={t("sidebar.collapseTree")}
                  aria-label={t("sidebar.collapseTree")}
                  className={headerButton}
                >
                  <CaretLeft weight="bold" className="size-3.5 rtl:rotate-180" />
                </button>
                <button
                  type="button"
                  onClick={() => setExpanded(new Set())}
                  title={t("sidebar.collapseAll")}
                  aria-label={t("sidebar.collapseAll")}
                  className={headerButton}
                >
                  <Folders weight="regular" className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExpanded(new Set(collectFolders(nodes)));
                    onRefresh?.();
                  }}
                  title={t("sidebar.refreshTree")}
                  aria-label={t("sidebar.refreshTree")}
                  className={headerButton}
                >
                  <ArrowsClockwise weight="regular" className="size-3.5" />
                </button>
              </div>
            </div>

            <div className="shrink-0 px-2 pt-2">
              <div className="relative">
                <MagnifyingGlass className="pointer-events-none absolute start-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("sidebar.searchFiles")}
                  dir="auto"
                  className="h-7 w-full rounded-md border border-border bg-background/60 ps-6.5 pe-6 text-[calc(11px*var(--font-scale))] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring/25"
                />
                {search ? (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label={t("common.collapse")}
                    className="absolute end-1.5 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
              {!workspace ? (
                <div className="px-2 py-6 text-center">
                  <p className="text-[calc(11px*var(--font-scale))] font-medium">{t("file.select")}</p>
                  <p className="mt-1 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground">
                    {t("file.selectDesc")}
                  </p>
                </div>
              ) : filtered.length === 0 ? (
                <p className="px-2 py-4 text-center text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                  {query ? t("sidebar.noResults") : t("sidebar.emptyFiles")}
                </p>
              ) : (
                <div dir="ltr">{renderNodes(filtered, 0)}</div>
              )}
            </div>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
            {!treeOpen ? (
              <button
                type="button"
                onClick={() => setTreeOpen(true)}
                aria-expanded={false}
                title={t("sidebar.expandTree")}
                aria-label={t("sidebar.expandTree")}
                className={cn(headerButton, "shrink-0")}
              >
                <CaretRight weight="bold" className="size-3.5 rtl:rotate-180" />
              </button>
            ) : null}
            <div
              role="tablist"
              aria-label={t("sidebar.openFiles")}
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
            >
              {openFiles.map((file) => {
                const active = file.path === activePath && !changesOpen;
                const name = basename(file.path);
                return (
                  <div
                    key={file.path}
                    onAuxClick={(event) => {
                      if (event.button === 1) onCloseFile(file.path);
                    }}
                    className={cn(
                      "group flex h-7 max-w-[190px] min-w-[96px] shrink-0 items-center rounded-md border transition-colors",
                      active
                        ? "border-border/80 bg-card text-foreground shadow-xs"
                        : "border-transparent text-muted-foreground hover:bg-muted/55 hover:text-foreground",
                    )}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => activateTab(file.path)}
                      title={file.path}
                      className="flex min-w-0 flex-1 items-center gap-1.5 rounded-s-md py-1.5 ps-2.5 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <FileIcon name={name} />
                      <span
                        dir="ltr"
                        className={cn(
                          "min-w-0 flex-1 truncate font-mono text-[calc(10.5px*var(--font-scale))] leading-4",
                          active && "font-medium",
                        )}
                      >
                        <bdi>{name}</bdi>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onCloseFile(file.path)}
                      title={t("sidebar.closeFile", { name })}
                      aria-label={t("sidebar.closeFile", { name })}
                      className="me-0.5 grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground/70 opacity-70 transition-colors hover:bg-rose-500/10 hover:text-rose-600 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:hover:text-rose-400"
                    >
                      <X weight="bold" className="size-3" />
                    </button>
                  </div>
                );
              })}
              {openFiles.length === 0 ? (
                <span className="ps-1.5 text-[calc(10px*var(--font-scale))] text-muted-foreground/70">
                  {t("sidebar.openFiles")}
                </span>
              ) : null}
            </div>
          </div>

          <section className="relative flex min-h-0 flex-1 flex-col">
            <div className={changesOpen ? "hidden" : "contents"}>{children}</div>
            {changesOpen ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-1.5 py-1.5">
                  <button
                    type="button"
                    onClick={() => selectChangeFile(-1)}
                    disabled={selectedChangeIndex <= 0}
                    aria-label={t("sidebar.prevChange")}
                    title={t("sidebar.prevChange")}
                    className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <CaretLeft weight="bold" className="size-3 rtl:rotate-180" />
                  </button>
                  <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                    {modifiedFiles.map((file) => {
                      const selected = file.path === selectedChangePath;
                      const name = basename(file.path);
                      const isOpen = openFiles.some(
                        (open) => open.path === file.path,
                      );
                      return (
                        <div
                          key={file.path}
                          className={cn(
                            "flex h-7 max-w-[190px] shrink-0 items-center gap-0.5 rounded-md border pe-0.5 transition-colors",
                            selected
                              ? "border-border/80 bg-card font-medium text-foreground shadow-xs"
                              : "border-transparent text-muted-foreground hover:bg-muted/55 hover:text-foreground",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedChangePath(file.path)}
                            aria-pressed={selected}
                            title={file.path}
                            className="flex min-w-0 flex-1 items-center gap-1.5 ps-1.5 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          >
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                file.status === "added"
                                  ? "bg-emerald-500"
                                  : "bg-amber-500",
                              )}
                              aria-hidden="true"
                            />
                            <FileIcon name={name} />
                            <span
                              dir="ltr"
                              className="min-w-0 flex-1 truncate font-mono text-[calc(10.5px*var(--font-scale))] leading-4"
                            >
                              <bdi>{name}</bdi>
                            </span>
                          </button>
                          {isOpen ? (
                            <button
                              type="button"
                              onClick={() => onCloseFile(file.path)}
                              title={t("sidebar.closeFile", { name })}
                              aria-label={t("sidebar.closeFile", { name })}
                              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground/70 opacity-70 transition-colors hover:bg-rose-500/10 hover:text-rose-600 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:hover:text-rose-400"
                            >
                              <X weight="bold" className="size-3" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                    {modifiedFiles.length === 0 ? (
                      <span className="ps-1 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                        {t("sidebar.noChanges")}
                      </span>
                    ) : null}
                  </div>
                  <span className="shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] tabular-nums text-muted-foreground">
                    {modifiedFiles.length > 0
                      ? `${selectedChangeIndex + 1}/${modifiedFiles.length}`
                      : "0/0"}
                  </span>
                  <button
                    type="button"
                    onClick={() => selectChangeFile(1)}
                    disabled={
                      selectedChangeIndex < 0 ||
                      selectedChangeIndex >= modifiedFiles.length - 1
                    }
                    aria-label={t("sidebar.nextChange")}
                    title={t("sidebar.nextChange")}
                    className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <CaretRight weight="bold" className="size-3 rtl:rotate-180" />
                  </button>
                </div>

                <div
                  dir="ltr"
                  className="grid shrink-0 grid-cols-2 border-b border-border/60 bg-card/40 text-[calc(9.5px*var(--font-scale))] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                >
                  <span className="px-3 py-1.5 text-center">{t("sidebar.before")}</span>
                  <span className="border-s border-border/60 px-3 py-1.5 text-center">
                    {t("sidebar.after")}
                  </span>
                </div>

                {diffLoading ? (
                  <p className="px-3 py-6 text-center text-[calc(11px*var(--font-scale))] text-muted-foreground">
                    {t("sidebar.loadingChanges")}
                  </p>
                ) : split.binary ? (
                  <p className="px-3 py-6 text-center text-[calc(11px*var(--font-scale))] text-muted-foreground">
                    {t("changes.binary")}
                  </p>
                ) : split.hunks.length === 0 ? (
                  <p className="px-3 py-6 text-center text-[calc(11px*var(--font-scale))] text-muted-foreground">
                    {t("sidebar.noChanges")}
                  </p>
                ) : (
                  <div
                    key={`${workspace?.id}:${diffTargetPath}`}
                    className="min-h-0 flex-1 overflow-auto"
                  >
                    <div
                      dir="ltr"
                      className="grid grid-cols-2 font-mono text-[calc(10.5px*var(--font-scale))] leading-[18px]"
                    >
                      {split.rows.map((row, index) => {
                        const firstOfHunk =
                          split.hunks[row.hunk]?.firstRow === index;
                        const current = row.hunk === currentHunk;
                        const beforeClass = current
                          ? "bg-amber-500/15"
                          : row.beforeKind === "remove"
                            ? "bg-rose-500/10 text-rose-800 dark:text-rose-200"
                            : row.beforeKind === null
                              ? "bg-muted/25"
                              : "text-muted-foreground/80";
                        const afterClass = current
                          ? "bg-amber-500/15"
                          : row.afterKind === "add"
                            ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                            : row.afterKind === null
                              ? "bg-muted/25"
                              : "text-muted-foreground/80";
                        return (
                          <Fragment key={index}>
                            <div
                              ref={
                                firstOfHunk
                                  ? (el) => {
                                      hunkRefs.current[row.hunk] = el;
                                    }
                                  : undefined
                              }
                              className={cn(
                                "flex min-w-0 items-start border-b border-border/20 border-s border-border/40",
                                beforeClass,
                              )}
                            >
                              <span className="w-8 shrink-0 select-none pe-1.5 text-end text-[calc(9px*var(--font-scale))] text-muted-foreground/50">
                                {row.beforeNum ?? ""}
                              </span>
                              <span className="min-w-0 flex-1 whitespace-pre-wrap pe-2 [overflow-wrap:anywhere]">
                                {coloredCells?.get(`${index}:b`)?.length ? (
                                  coloredCells
                                    .get(`${index}:b`)!
                                    .map((segment, segmentIndex) => (
                                      <span key={segmentIndex} className={segment.className}>
                                        {segment.text}
                                      </span>
                                    ))
                                ) : (
                                  (row.beforeText || " ")
                                )}
                              </span>
                            </div>
                            <div
                              className={cn(
                                "flex min-w-0 items-start border-b border-border/20 border-s border-border/40",
                                afterClass,
                              )}
                            >
                              <span className="w-8 shrink-0 select-none pe-1.5 text-end text-[calc(9px*var(--font-scale))] text-muted-foreground/50">
                                {row.afterNum ?? ""}
                              </span>
                              <span className="min-w-0 flex-1 whitespace-pre-wrap pe-2 [overflow-wrap:anywhere]">
                                {coloredCells?.get(`${index}:a`)?.length ? (
                                  coloredCells
                                    .get(`${index}:a`)!
                                    .map((segment, segmentIndex) => (
                                      <span key={segmentIndex} className={segment.className}>
                                        {segment.text}
                                      </span>
                                    ))
                                ) : (
                                  (row.afterText || " ")
                                )}
                              </span>
                            </div>
                          </Fragment>
                        );
                      })}
                    </div>
                    {diffTruncated ? (
                      <p className="px-3 py-2 text-center font-mono text-[calc(9.5px*var(--font-scale))] text-amber-700 dark:text-amber-300">
                        {t("file.truncated")}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            ) : !hasActiveFile ? (
              <div className="grid min-h-0 flex-1 place-items-center px-4">
                <div className="text-center">
                  <p className="text-[calc(11.5px*var(--font-scale))] font-medium">
                    {t("file.select")}
                  </p>
                  <p className="mt-1 text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
                    {t("file.selectDesc")}
                  </p>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      </div>

      <div className="flex h-8 shrink-0 items-center gap-1 border-t border-border/60 px-1.5">
        <span
          className="flex min-w-0 flex-1 items-center gap-1 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground"
          title={workspace?.branch ?? undefined}
        >
          <GitBranch className="size-2.5 shrink-0" />
          <span className="truncate">{workspace?.branch ?? "—"}</span>
        </span>
        <button
          type="button"
          onClick={() => {
            if (!changesOpen) setTreeOpen(false);
            setChangesOpen((open) => !open);
          }}
          aria-pressed={changesOpen}
          aria-label={t("sidebar.reviewChanges")}
          title={t("sidebar.reviewChanges")}
          className={cn(
            "flex h-6 shrink-0 items-center gap-1 rounded px-1.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            changesOpen
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          )}
        >
          <GitDiff weight="regular" className="size-3.5 shrink-0" />
          <span className="shrink-0 rounded-full bg-muted px-1 py-px font-mono text-[calc(8.5px*var(--font-scale))] leading-3.5 text-muted-foreground">
            {modifiedFiles.length > 99 ? "99+" : modifiedFiles.length}
          </span>
        </button>
        <span
          className="flex shrink-0 items-center gap-1 font-mono text-[calc(9px*var(--font-scale))] tabular-nums"
          title={t("sidebar.changesCount", { count: split.hunks.length })}
        >
          <span className="text-emerald-600 dark:text-emerald-400">
            +{split.added}
          </span>
          <span className="text-rose-600 dark:text-rose-400">
            −{split.removed}
          </span>
          <span className="text-muted-foreground">{split.hunks.length}</span>
        </span>
        <span className="flex shrink-0 items-center">
          <button
            type="button"
            onClick={() => goToHunk(currentHunk - 1)}
            disabled={split.hunks.length === 0}
            aria-label={t("sidebar.prevChange")}
            title={t("sidebar.prevChange")}
            className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <CaretUp weight="bold" className="size-2.5" />
          </button>
          <span className="min-w-8 text-center font-mono text-[calc(9px*var(--font-scale))] tabular-nums text-muted-foreground">
            {split.hunks.length > 0
              ? `${currentHunk + 1}/${split.hunks.length}`
              : "0/0"}
          </span>
          <button
            type="button"
            onClick={() => goToHunk(currentHunk + 1)}
            disabled={split.hunks.length === 0}
            aria-label={t("sidebar.nextChange")}
            title={t("sidebar.nextChange")}
            className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <CaretDown weight="bold" className="size-2.5" />
          </button>
          <button
            type="button"
            onClick={() => setDiffReloadKey((key) => key + 1)}
            aria-label={t("file.reload")}
            title={t("file.reload")}
            className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <ArrowsClockwise weight="regular" className="size-3" />
          </button>
        </span>
      </div>
    </aside>
  );
}
