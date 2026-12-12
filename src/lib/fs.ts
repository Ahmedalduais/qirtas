import { invoke } from "@tauri-apps/api/core";
import type { FileNode } from "@/lib/workspaces";

/**
 * Native workspace access. Outside Tauri there is no filesystem, so callers
 * show an empty state instead of a file list.
 */
export const isNativeFs =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type FsEntry = {
  name: string;
  /** Path relative to the listing root, always with `/` separators. */
  path: string;
  kind: "file" | "folder";
  children?: FsEntry[];
};

export type FsListing = {
  root: string;
  name: string;
  entries: FsEntry[];
  truncated: boolean;
};

export type FsFile = {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
  binary: boolean;
};

export type GitEntry = { path: string; status: "added" | "modified" };

export type GitStatus = { branch: string; entries: GitEntry[] };

export type GitDiff = { text: string; truncated: boolean };

export async function fsList(root: string): Promise<FsListing> {
  return invoke<FsListing>("fs_list", { path: root });
}

export async function fsRead(path: string): Promise<FsFile> {
  return invoke<FsFile>("fs_read", { path });
}

export async function fsWrite(path: string, content: string): Promise<number> {
  return invoke<number>("fs_write", { path, content });
}

export async function gitBranch(root: string): Promise<string> {
  return invoke<string>("git_branch", { root });
}

export async function gitStatus(root: string): Promise<GitStatus> {
  return invoke<GitStatus>("git_status", { root });
}

export async function gitDiff(
  root: string,
  path?: string,
  staged?: boolean,
): Promise<GitDiff> {
  return invoke<GitDiff>("git_diff", { root, path, staged });
}

/** Joins a workspace root with a relative path using the root's separator. */
export function joinPath(root: string, relative: string): string {
  if (!relative) return root;
  const base = root.replace(/[\\/]+$/, "");
  const windows = /^[A-Za-z]:[\\/]/.test(root) || root.includes("\\");
  return windows
    ? `${base}\\${relative.replace(/\//g, "\\")}`
    : `${base}/${relative}`;
}

/** True for paths that do not point at the disk (empty or `~`-prefixed). */
export function isVirtualPath(path: string | undefined): boolean {
  return !path || path.startsWith("~");
}

/** Converts a native listing into the tree shape the sidebar renders. */
export function toFileNodes(
  entries: FsEntry[],
  statuses: Map<string, "added" | "modified"> = new Map(),
): FileNode[] {
  return entries.map((entry) => {
    if (entry.kind === "folder") {
      return {
        name: entry.name,
        type: "folder" as const,
        path: entry.path,
        children: toFileNodes(entry.children ?? [], statuses),
      };
    }
    return {
      name: entry.name,
      type: "file" as const,
      path: entry.path,
      status: statuses.get(entry.path),
    };
  });
}
