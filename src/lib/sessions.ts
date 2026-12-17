import { invoke } from "@tauri-apps/api/core";
import {
  forgetChatSnapshot,
  listChatSnapshots,
  readChatSnapshot,
} from "@/lib/chat-cache";
import type { ChatMessage } from "@/lib/chat-data";
import { buildEditSpec } from "@/lib/agent-diff";
import {
  readLineRange,
  toolAction,
  toolResultMeta,
  toolTarget,
} from "@/lib/tool-display";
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
  /** Block kind from the JSONL store; absent on older transcripts (= text). */
  kind?: "text" | "thinking" | "tool_use" | "tool_result" | "image" | "document";
  text: string;
  toolUseId?: string;
  toolName?: string;
  input?: unknown;
  isError?: boolean;
  mediaType?: string;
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

const SILENT_TOOLS = new Set([
  "todowrite",
  "todo",
  "enterplanmode",
  "exitplanmode",
]);

function isSilentTool(name: string): boolean {
  return SILENT_TOOLS.has(name.replace(/[^a-z]/gi, "").toLowerCase());
}

/**
 * Rebuilds the rich transcript rows (text, reasoning, tool calls, edits)
 * from the JSONL blocks, mirroring how live runtime events build them.
 */
function restoredMessages(
  entryId: string,
  time: string,
  messages: SessionMessage[],
): ChatMessage[] {
  const rows: ChatMessage[] = [];
  const rowByToolUseId = new Map<string, number>();
  let mergeAssistant = false;
  const nextId = () => `${entryId}-restored-${rows.length}`;

  for (const message of messages) {
    const kind = message.kind ?? "text";

    if (kind === "thinking") {
      rows.push({
        id: nextId(),
        kind: "reasoning",
        seconds: 0,
        running: false,
        text: message.text,
        time,
      });
      mergeAssistant = false;
      continue;
    }

    if (kind === "tool_use") {
      const name = message.toolName ?? "other";
      const input = message.input ?? null;
      const spec = buildEditSpec(name, input);
      if (message.toolUseId) {
        rowByToolUseId.set(message.toolUseId, rows.length);
      }
      if (spec) {
        rows.push({
          id: nextId(),
          kind: "edit",
          spec,
          applying: false,
          toolName: name,
          time,
        });
      } else if (isSilentTool(name)) {
        if (message.toolUseId) rowByToolUseId.set(message.toolUseId, -1);
      } else {
        const detail = toolTarget(name, input) || name;
        rows.push({
          id: nextId(),
          kind: "tool",
          command: detail,
          detail,
          range:
            toolAction(name).kind === "read"
              ? readLineRange(input)
              : undefined,
          toolName: name,
          status: "running",
          time,
        });
      }
      mergeAssistant = false;
      continue;
    }

    if (kind === "tool_result") {
      const index = message.toolUseId
        ? rowByToolUseId.get(message.toolUseId)
        : undefined;
      if (index !== undefined && index >= 0) {
        const row = rows[index];
        if (row.kind === "edit") {
          rows[index] = message.isError
            ? {
                id: row.id,
                kind: "tool",
                command: row.spec.file,
                detail: row.spec.file,
                toolName: row.toolName,
                status: "error",
                output: message.text || undefined,
                time: row.time,
              }
            : { ...row, applying: false };
        } else if (row.kind === "tool") {
          const meta = message.isError
            ? null
            : toolResultMeta(row.toolName ?? "", message.text || undefined);
          rows[index] = {
            ...row,
            status: message.isError ? "error" : "success",
            output: message.text || undefined,
            range:
              toolAction(row.toolName).kind === "read"
                ? (readLineRange(null, message.text) ?? row.range)
                : row.range,
            metaKey: meta?.key,
            metaCount: meta?.count,
          };
        }
      }
      mergeAssistant = false;
      continue;
    }

    if (kind === "image" || kind === "document") {
      const attachment = {
        name:
          kind === "image" ? "image" : message.text || "document",
        mime: message.mediaType ?? "application/octet-stream",
      };
      const lastIndex = rows.length - 1;
      const last = rows[lastIndex];
      if (last?.kind === "user") {
        rows[lastIndex] = {
          ...last,
          attachments: [...(last.attachments ?? []), attachment],
        };
      } else {
        rows.push({
          id: nextId(),
          kind: "user",
          text:
            kind === "document" && message.text ? message.text : undefined,
          attachments: [attachment],
          time,
        });
      }
      mergeAssistant = false;
      continue;
    }

    // Plain text (also the fallback for unknown kinds).
    if (message.role === "user") {
      rows.push({ id: nextId(), kind: "user", text: message.text, time });
      mergeAssistant = false;
    } else if (
      mergeAssistant &&
      rows[rows.length - 1]?.kind === "assistant"
    ) {
      const lastIndex = rows.length - 1;
      const last = rows[lastIndex];
      if (last.kind === "assistant") {
        rows[lastIndex] = {
          ...last,
          text: `${last.text ?? ""}${message.text}`,
        };
      }
    } else {
      rows.push({ id: nextId(), kind: "assistant", text: message.text, time });
      mergeAssistant = true;
    }
  }

  // A tool call whose result never arrived was interrupted mid-turn.
  return rows.map((row) =>
    row.kind === "tool" && row.status === "running"
      ? { ...row, status: "error" as const }
      : row,
  );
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
  return restoredMessages(entry.id, clock(transcript.updatedAt), transcript.messages);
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
