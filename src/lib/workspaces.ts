import type { TKey } from "@/lib/i18n";

/* ------------------------------------------------------------------ */
/* Workspaces & sessions                                               */
/* ------------------------------------------------------------------ */

export type SessionKind = "chat" | "terminal";

export type WorkspaceSession = {
  id: string;
  kind: SessionKind;
  titleKey: TKey;
  /** Display title for a resumed session; falls back to `titleKey`. */
  title?: string;
  command?: string;
  running?: boolean;
};

export type Workspace = {
  id: string;
  name: string;
  path: string;
  branch: string;
  initials: string;
  sessions: WorkspaceSession[];
};

/* ------------------------------------------------------------------ */
/* File tree                                                           */
/* ------------------------------------------------------------------ */

export type FileNode = {
  name: string;
  type: "file" | "folder";
  path: string;
  status?: "modified" | "added";
  children?: FileNode[];
};

export function countFiles(nodes: FileNode[]): number {
  return nodes.reduce((total, node) => {
    if (node.type === "file") return total + 1;
    return total + countFiles(node.children ?? []);
  }, 0);
}

export function basename(path: string): string {
  return path.split("/").pop() ?? path;
}
