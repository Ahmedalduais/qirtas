import type { TKey } from "@/lib/i18n";

export type PaneKind = "chat" | "terminal";

export type PaneLeaf = {
  type: "leaf";
  id: string;
  kind: PaneKind;
  sessionId?: string;
  titleKey?: TKey;
  title?: string;
  command?: string;
  /** Selected agent profile; absent means the default (Architect). */
  agentId?: string;
};

export type PaneSplit = {
  type: "split";
  id: string;
  /** row = panes side by side, column = panes stacked */
  orientation: "row" | "column";
  children: PaneNode[];
  /** Relative sizes of children; omitted means equal. */
  sizes?: number[];
};

export type PaneNode = PaneLeaf | PaneSplit;

export type DropEdge = "left" | "right" | "top" | "bottom";

export type Insertion = {
  orientation: "row" | "column";
  before: boolean;
};

export const MAX_PANES = 6;

let seq = 0;

export function nextPaneId(prefix = "pane") {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export function createPane(input: {
  kind: PaneKind;
  titleKey?: TKey;
  title?: string;
  command?: string;
  sessionId?: string;
  agentId?: string;
}): PaneLeaf {
  return {
    ...input,
    type: "leaf",
    id: nextPaneId(),
    sessionId:
      input.sessionId ??
      `${input.kind}-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`,
  };
}

export function countPanes(node: PaneNode): number {
  return node.type === "leaf"
    ? 1
    : node.children.reduce((total, child) => total + countPanes(child), 0);
}

export function listPanes(node: PaneNode): PaneLeaf[] {
  if (node.type === "leaf") return [node];
  return node.children.flatMap(listPanes);
}

export function findPane(node: PaneNode, id: string): PaneLeaf | null {
  if (node.type === "leaf") return node.id === id ? node : null;
  for (const child of node.children) {
    const match = findPane(child, id);
    if (match) return match;
  }
  return null;
}

export function insertionForEdge(
  edge: DropEdge,
  isRTL = false,
): Insertion {
  switch (edge) {
    case "left":
      return { orientation: "row", before: !isRTL };
    case "right":
      return { orientation: "row", before: isRTL };
    case "top":
      return { orientation: "column", before: true };
    default:
      return { orientation: "column", before: false };
  }
}

/**
 * Inserts `pane` next to `targetId`. When the nearest split already runs along
 * the requested axis the pane is added as a sibling instead of nesting another
 * split level, which keeps the tree flat.
 */
export function addPane(
  root: PaneNode,
  targetId: string,
  insertion: Insertion,
  pane: PaneLeaf,
): PaneNode {
  let inserted = false;

  const walk = (node: PaneNode): PaneNode => {
    if (inserted) return node;

    if (node.type === "leaf") {
      if (node.id !== targetId) return node;
      inserted = true;
      return {
        type: "split",
        id: nextPaneId("split"),
        orientation: insertion.orientation,
        children: insertion.before ? [pane, node] : [node, pane],
      };
    }

    if (node.orientation === insertion.orientation) {
      const index = node.children.findIndex(
        (child) => findPane(child, targetId) !== null,
      );
      if (index !== -1) {
        inserted = true;
        const children = [...node.children];
        children.splice(insertion.before ? index : index + 1, 0, pane);
        return { ...node, children };
      }
    }

    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      if (findPane(child, targetId) === null) continue;
      const next = walk(child);
      if (next !== child) {
        const children = [...node.children];
        children[index] = next;
        return { ...node, children };
      }
    }

    return node;
  };

  const next = walk(root);
  return inserted ? next : root;
}

export function splitPane(
  root: PaneNode,
  targetId: string,
  orientation: "row" | "column",
  pane: PaneLeaf,
  before = false,
): PaneNode {
  return addPane(root, targetId, { orientation, before }, pane);
}

export function removePane(root: PaneNode, paneId: string): PaneNode | null {
  if (root.type === "leaf") return root.id === paneId ? null : root;

  const children = root.children
    .map((child) => removePane(child, paneId))
    .filter((child): child is PaneNode => child !== null);

  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { ...root, children };
}

export function movePane(
  root: PaneNode,
  paneId: string,
  targetId: string,
  insertion: Insertion,
): PaneNode {
  if (paneId === targetId) return root;
  const pane = findPane(root, paneId);
  if (!pane) return root;

  const pruned = removePane(root, paneId);
  if (!pruned) return root;
  if (!findPane(pruned, targetId)) return root;

  return addPane(pruned, targetId, insertion, pane);
}

export function updatePane(
  root: PaneNode,
  paneId: string,
  patch: Partial<Omit<PaneLeaf, "type" | "id">>,
): PaneNode {
  if (root.type === "leaf") {
    return root.id === paneId ? { ...root, ...patch } : root;
  }
  return {
    ...root,
    children: root.children.map((child) => updatePane(child, paneId, patch)),
  };
}

export function resizeSplit(
  root: PaneNode,
  splitId: string,
  sizes: number[] | null,
): PaneNode {
  if (root.type === "leaf") return root;
  if (root.id === splitId) {
    return sizes ? { ...root, sizes } : { ...root, sizes: undefined };
  }
  return {
    ...root,
    children: root.children.map((child) => resizeSplit(child, splitId, sizes)),
  };
}

