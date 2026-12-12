import { useSyncExternalStore } from "react";
import type { PaneNode } from "@/lib/panes";

/** Agent/model/provider shown in the footer for the focused chat pane. */
export type ChatStatus = {
  agent: string;
  model: string;
  provider: string;
  busy: boolean;
};

const statuses = new Map<string, ChatStatus>();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

export function setChatStatus(paneId: string, next: ChatStatus) {
  const current = statuses.get(paneId);
  if (
    current &&
    current.agent === next.agent &&
    current.model === next.model &&
    current.provider === next.provider &&
    current.busy === next.busy
  ) {
    return;
  }
  statuses.set(paneId, next);
  emit();
}

export function clearChatStatus(paneId: string) {
  if (statuses.delete(paneId)) emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useChatStatus(paneId: string | null): ChatStatus | null {
  return useSyncExternalStore(
    subscribe,
    () => (paneId ? (statuses.get(paneId) ?? null) : null),
    () => null,
  );
}

/** First chat pane of a tab, so the footer can follow the visible pane. */
export function firstChatPaneId(node: PaneNode | undefined): string | null {
  if (!node) return null;
  if (node.type === "leaf") return node.kind === "chat" ? node.id : null;
  for (const child of node.children) {
    const found = firstChatPaneId(child);
    if (found) return found;
  }
  return null;
}
