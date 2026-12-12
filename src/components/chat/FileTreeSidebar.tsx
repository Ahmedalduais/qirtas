import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowsClockwise,
  CaretDown,
  File,
  FileCode,
  FileCss,
  FileHtml,
  FileJs,
  FileJsx,
  FileMd,
  FileRs,
  FileText,
  FileTs,
  FileTsx,
  Folders,
  Folder,
  FolderOpen,
  GitBranch,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { countFiles, type FileNode, type Workspace } from "@/lib/workspaces";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type FileTreeSidebarProps = {
  workspace: Workspace | undefined;
  nodes: FileNode[];
  activePath?: string;
  onOpenFile: (workspaceId: string, path: string) => void;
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

function FileIcon({ name }: { name: string }) {
  const extension = name.includes(".") ? name.split(".").pop() : "";

  switch (extension) {
    case "tsx":
      return (
        <FileTsx
          weight="duotone"
          className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400"
        />
      );
    case "ts":
      return (
        <FileTs
          weight="duotone"
          className="size-3.5 shrink-0 text-sky-700 dark:text-sky-400"
        />
      );
    case "jsx":
      return (
        <FileJsx
          weight="duotone"
          className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
        />
      );
    case "js":
      return (
        <FileJs
          weight="duotone"
          className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
        />
      );
    case "css":
      return (
        <FileCss
          weight="duotone"
          className="size-3.5 shrink-0 text-fuchsia-600 dark:text-fuchsia-400"
        />
      );
    case "rs":
      return (
        <FileRs
          weight="duotone"
          className="size-3.5 shrink-0 text-orange-600 dark:text-orange-400"
        />
      );
    case "md":
      return (
        <FileMd
          weight="duotone"
          className="size-3.5 shrink-0 text-slate-600 dark:text-slate-400"
        />
      );
    case "html":
    case "svg":
      return (
        <FileHtml
          weight="duotone"
          className="size-3.5 shrink-0 text-rose-600 dark:text-rose-400"
        />
      );
    case "json":
    case "toml":
    case "lock":
      return (
        <FileCode
          weight="duotone"
          className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
      );
    case "ico":
    case "png":
    case "jpg":
      return (
        <FileText
          weight="duotone"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      );
    default:
      return (
        <File
          weight="duotone"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      );
  }
}

export function FileTreeSidebar({
  workspace,
  nodes,
  activePath,
  onOpenFile,
  onRefresh,
}: FileTreeSidebarProps) {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(collectFolders(nodes)),
  );

  const query = search.trim().toLowerCase();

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

  return (
    <aside className="flex w-[254px] shrink-0 flex-col border-e border-border/70 bg-sidebar">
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
            onClick={() => setExpanded(new Set())}
            title={t("sidebar.collapseAll")}
            aria-label={t("sidebar.collapseAll")}
            className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
            className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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

      <div className="flex shrink-0 items-center justify-between border-t border-border/60 px-3 py-2 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1">
          <GitBranch className="size-2.5 shrink-0" />
          <span className="truncate">{workspace?.branch ?? "—"}</span>
        </span>
        <span className="shrink-0">
          {t("sidebar.filesCount", { count: total })}
        </span>
      </div>
    </aside>
  );
}
