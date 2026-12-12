import { invoke } from "@tauri-apps/api/core";
import {
  forgetChatSnapshot,
  listChatSnapshots,
  readChatSnapshot,
} from "@/lib/chat-cache";
import type { ChatMessage } from "@/lib/chat-data";
import { isNativeFs } from "@/lib/fs";
import type { TKey } from "@/lib/i18n";
import { listPanes } from "@/lib/panes";
import { loadLayout } from "@/lib/session-layout";

/**
 * Session catalogue.
 *
 * Inside Tauri the source of truth is the JSONL store written by
 * `agent_runtime`. The browser preview has no store, so it derives the same
 * list from the transcript snapshots kept in localStorage.
 */

export type SessionSummary = {
  id: string;
  /** User-chosen title; empty until renamed. */
  title: string;
  provider: string;
  model: string;
  /** Epoch seconds for native sessions, milliseconds for preview ones. */
  updatedAt: number;
  messages: number;
  size: number;
  preview: string;
};

export type SessionEntry = SessionSummary & {
  source: "native" | "local";
  /** Transcript key for a preview session. */
  paneId?: string;
  /** Tab label key, translated by the dialog when there is no custom title. */
  titleKey?: TKey;
};

export type SessionMessage = {
  role: "user" | "assistant";
  text: string;
};

export type SessionTranscript = {
  id: string;
  title: string;
  provider: string;
  model: string;
  updatedAt: number;
  messages: SessionMessage[];
};

export type SessionExport = { filename: string; markdown: string };

const TITLE_KEY = "cersei-session-titles";

function loadTitles(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(TITLE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function saveTitle(id: string, title: string) {
  if (typeof window === "undefined") return;
  const titles = loadTitles();
  const trimmed = title.trim();
  if (trimmed) titles[id] = trimmed;
  else delete titles[id];
  try {
    window.localStorage.setItem(TITLE_KEY, JSON.stringify(titles));
  } catch {
    /* private mode: the rename lasts for this session only */
  }
}

function firstUserText(messages: ChatMessage[]): string {
  const message = messages.find(
    (entry) => entry.kind === "user" && Boolean(entry.text?.trim()),
  );
  if (!message || message.kind !== "user") return "";
  return (message.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
}

function localSessions(): SessionEntry[] {
  const layout = loadLayout();
  const titles = loadTitles();

  // pane id -> owning tab, so a restored session keeps its tab title.
  const owners = new Map<
    string,
    { title?: string; titleKey?: TKey }
  >();
  for (const tab of layout?.tabs ?? []) {
    if (!tab.layout) continue;
    for (const pane of listPanes(tab.layout)) {
      if (pane.kind === "chat") {
        owners.set(pane.id, { title: tab.title, titleKey: tab.titleKey });
      }
    }
  }

  return listChatSnapshots()
    .filter(({ snapshot }) => snapshot.messages.length > 0)
    .map(({ paneId, snapshot }) => {
      const owner = owners.get(paneId);
      return {
        id: paneId,
        paneId,
        title: titles[paneId] ?? owner?.title ?? "",
        titleKey: owner?.titleKey,
        provider: "",
        model: snapshot.modelId,
        updatedAt: snapshot.updatedAt ?? 0,
        messages: snapshot.messages.length,
        size: 0,
        preview: firstUserText(snapshot.messages),
        source: "local" as const,
      };
    })
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

export async function listSessions(): Promise<SessionEntry[]> {
  if (!isNativeFs) return localSessions();
  try {
    const rows = await invoke<SessionSummary[]>("sessions_list");
    return rows.map((row) => ({ ...row, source: "native" as const }));
  } catch {
    return [];
  }
}

function clock(seconds: number): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    numberingSystem: "latn",
  });
}

/** Chat messages ready to paint, either restored natively or from a snapshot. */
export async function loadResumeMessages(
  entry: SessionEntry,
): Promise<ChatMessage[]> {
  if (entry.source === "local") {
    const snapshot = readChatSnapshot(entry.paneId ?? entry.id);
    return snapshot?.messages ?? [];
  }

  const transcript = await invoke<SessionTranscript>("sessions_read", {
    sessionId: entry.id,
  });
  const time = clock(transcript.updatedAt);
  return transcript.messages.map((message, index) => ({
    id: `${transcript.id}-m${index}`,
    kind: message.role === "user" ? ("user" as const) : ("assistant" as const),
    text: message.text,
    time,
  }));
}

export async function renameSession(entry: SessionEntry, title: string) {
  if (entry.source === "local") {
    saveTitle(entry.paneId ?? entry.id, title);
    return;
  }
  await invoke("sessions_rename", { sessionId: entry.id, title });
}

export async function deleteSession(entry: SessionEntry): Promise<boolean> {
  if (entry.source === "local") {
    // The preview list is derived from snapshots, so forgetting the snapshot
    // is what removes the row.
    forgetChatSnapshot(entry.paneId ?? entry.id);
    saveTitle(entry.paneId ?? entry.id, "");
    return true;
  }
  return invoke<boolean>("sessions_delete", { sessionId: entry.id });
}

function localMarkdown(entry: SessionEntry, messages: ChatMessage[]): string {
  const title = entry.title || entry.preview || entry.id;
  let out = `# ${title}\n\n`;
  for (const message of messages) {
    if (message.kind !== "user" && message.kind !== "assistant") continue;
    const text = message.text ?? "";
    if (!text.trim()) continue;
    out += `**${message.kind === "user" ? "You" : "Qirtas"}**\n\n${text.trim()}\n\n---\n\n`;
  }
  return out;
}

export async function exportSession(entry: SessionEntry): Promise<SessionExport> {
  if (entry.source === "local") {
    const snapshot = readChatSnapshot(entry.paneId ?? entry.id);
    return {
      filename: `${entry.id}.md`,
      markdown: localMarkdown(entry, snapshot?.messages ?? []),
    };
  }
  return invoke<SessionExport>("sessions_export", { sessionId: entry.id });
}

/** Copies the export and hands it to the browser as a download. */
export async function downloadSessionExport(file: SessionExport) {
  try {
    await navigator.clipboard.writeText(file.markdown);
  } catch {
    /* clipboard unavailable: the download still works */
  }

  const blob = new Blob([file.markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
