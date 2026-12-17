import type { ChatMessage, Task } from "@/lib/chat-data";
import { isNativeFs } from "@/lib/fs";

export type ChatSnapshot = {
  messages: ChatMessage[];
  tasks: Task[];
  agentId: string;
  modelId: string;
  /** Epoch milliseconds of the last write; used by the sessions screen. */
  updatedAt?: number;
};

/**
 * Transcript snapshots glide across tab switches inside the session.
 *
 * On the desktop (native) the JSONL store in the app-data `sessions` folder
 * is the single source of truth, so snapshots live in memory only: panes
 * rehydrate from `sessions_read` whenever their in-memory copy is empty.
 * Persisting every transcript into the ~5MB localStorage quota instead let
 * the quota-pruning path silently drop whole conversations from disk when
 * the store filled up. The browser preview has no backend store, so there
 * localStorage remains the only home and keeps the debounced persistence.
 */
const STORAGE_KEY = "cersei-transcripts";
const DEBOUNCE_MS = 600;
const PERSIST_SNAPSHOTS =
  typeof window !== "undefined" && !isNativeFs;

function isSnapshot(value: unknown): value is ChatSnapshot {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    Array.isArray(record.messages) &&
    Array.isArray(record.tasks) &&
    typeof record.agentId === "string" &&
    typeof record.modelId === "string"
  );
}

/** A message that was mid-stream when the app closed is no longer live. */
function settle(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => {
    if (message.kind === "assistant" && message.streaming) {
      return { ...message, streaming: false };
    }
    if (message.kind === "edit" && message.applying) {
      return { ...message, applying: false };
    }
    if (message.kind === "reasoning" && message.running) {
      return { ...message, running: false };
    }
    return message;
  });
}

function loadSnapshots(): Map<string, ChatSnapshot> {
  const snapshots = new Map<string, ChatSnapshot>();
  if (typeof window === "undefined") return snapshots;
  if (isNativeFs) {
    // Drop the legacy localStorage copies: they duplicated the JSONL store
    // and their only remaining effect was eating the shared quota.
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable: nothing to reclaim */
    }
    return snapshots;
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return snapshots;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return snapshots;

    for (const [key, value] of Object.entries(parsed)) {
      if (!isSnapshot(value)) continue;
      snapshots.set(key, { ...value, messages: settle(value.messages) });
    }
  } catch {
    /* corrupt storage: start clean */
  }

  return snapshots;
}

const snapshots = loadSnapshots();
let flushHandle: number | null = null;
let hooked = false;

/** Messages kept when even one transcript is too large for the quota. */
const TRIMMED_MESSAGES = 300;
const TRIMMED_OUTPUT = 8_000;

function writeAll(entries: [string, ChatSnapshot][]) {
  // Attachment bytes stay in-memory for thumbnails; only names are persisted,
  // so a few large images cannot blow the localStorage quota.
  const persistable: [string, ChatSnapshot][] = entries.map(([key, snapshot]) => [
    key,
    {
      ...snapshot,
      messages: snapshot.messages.map((message) =>
        message.kind === "user" && message.attachments
          ? {
              ...message,
              attachments: message.attachments.map(({ name, mime }) => ({
                name,
                mime,
              })),
            }
          : message,
      ),
    },
  ]);
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(Object.fromEntries(persistable)),
  );
}

/** Last-resort shrink of one transcript so the tab still restores. */
function trimSnapshot(snapshot: ChatSnapshot): ChatSnapshot {
  const messages = snapshot.messages
    .slice(-TRIMMED_MESSAGES)
    .map((message) =>
      message.kind === "tool" &&
      message.output &&
      message.output.length > TRIMMED_OUTPUT
        ? { ...message, output: `${message.output.slice(0, TRIMMED_OUTPUT)}…` }
        : message,
    );
  return { ...snapshot, messages };
}

function flush() {
  flushHandle = null;
  if (!PERSIST_SNAPSHOTS) return;
  const entries = [...snapshots.entries()];
  try {
    writeAll(entries);
    return;
  } catch {
    /* quota: retry below with fewer transcripts */
  }

  // The live Map keeps every tab for this session; only the on-disk copy is
  // pruned, oldest first, until the quota fits. Previously the write was
  // dropped after a single failure, so a full disk silently froze transcripts
  // at the moment the user started the longest conversations.
  let keep = [...entries].sort(
    (a, b) => (a[1].updatedAt ?? 0) - (b[1].updatedAt ?? 0),
  );
  while (keep.length > 1) {
    keep = keep.slice(Math.max(1, Math.floor(keep.length / 2)));
    try {
      writeAll(keep);
      return;
    } catch {
      /* shrink further */
    }
  }

  if (keep.length === 1) {
    try {
      writeAll([[keep[0][0], trimSnapshot(keep[0][1])]]);
    } catch {
      /* privacy mode or a single transcript over quota: memory only */
    }
  }
}

export function readChatSnapshot(paneId: string): ChatSnapshot | undefined {
  return snapshots.get(paneId);
}

/** Every stored transcript, used by the browser-preview sessions list. */
export function listChatSnapshots(): { paneId: string; snapshot: ChatSnapshot }[] {
  return [...snapshots.entries()].map(([paneId, snapshot]) => ({
    paneId,
    snapshot,
  }));
}

export function writeChatSnapshot(paneId: string, snapshot: ChatSnapshot) {
  snapshots.set(paneId, { ...snapshot, updatedAt: Date.now() });
  if (!PERSIST_SNAPSHOTS) return;
  if (flushHandle !== null) return;

  flushHandle = window.setTimeout(flush, DEBOUNCE_MS);
  // A reload can happen before the debounce fires.
  if (!hooked) {
    hooked = true;
    window.addEventListener("beforeunload", flush);
  }
}

export function forgetChatSnapshot(paneId: string) {
  if (!snapshots.delete(paneId)) return;
  if (typeof window === "undefined") return;
  flush();
}
