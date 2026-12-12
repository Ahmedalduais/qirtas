import {
  exportSession,
  listSessions,
  type SessionEntry,
} from "@/lib/sessions";

/**
 * Local data management for the Data settings tab.
 *
 * Everything the UI persists lives in `localStorage` under `cersei-*`; the
 * desktop build additionally keeps transcripts in the Rust session store. A
 * backup therefore bundles both, and restore only writes the local keys (the
 * JSONL store is owned by Rust).
 */

const PREFIX = "cersei-";

export type StoredEntry = { key: string; bytes: number };

export function storedEntries(): StoredEntry[] {
  if (typeof window === "undefined") return [];
  const entries: StoredEntry[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key || !key.startsWith(PREFIX)) continue;
    const value = window.localStorage.getItem(key) ?? "";
    entries.push({ key, bytes: value.length * 2 });
  }
  return entries.sort((left, right) => left.key.localeCompare(right.key));
}

export function storageUsage(): { keys: number; bytes: number } {
  const entries = storedEntries();
  return {
    keys: entries.length,
    bytes: entries.reduce((total, entry) => total + entry.bytes, 0),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type BackupFile = {
  /** `cersei` is the pre-rename marker and still restores. */
  app: "qirtas" | "cersei";
  version: 1;
  createdAt: string;
  local: Record<string, string>;
  sessions: { id: string; title: string; markdown: string }[];
};

/** Raw `localStorage` values, so a restore is byte-for-byte identical. */
function localSnapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of storedEntries()) {
    const value = window.localStorage.getItem(entry.key);
    if (value !== null) out[entry.key] = value;
  }
  return out;
}

export async function buildBackup(): Promise<BackupFile> {
  let sessions: BackupFile["sessions"] = [];
  try {
    const rows: SessionEntry[] = await listSessions();
    sessions = await Promise.all(
      rows
        .filter((row) => row.source === "native")
        .map(async (row) => {
          try {
            const file = await exportSession(row);
            return { id: row.id, title: row.title, markdown: file.markdown };
          } catch {
            return { id: row.id, title: row.title, markdown: "" };
          }
        }),
    );
  } catch {
    // A backup without transcripts is still useful; keep the local keys.
  }

  return {
    app: "qirtas",
    version: 1,
    createdAt: new Date().toISOString(),
    local: localSnapshot(),
    sessions,
  };
}

export function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/** All transcripts as one Markdown file, newest first. */
export async function exportAllSessions(): Promise<{
  filename: string;
  markdown: string;
  count: number;
}> {
  const rows = await listSessions();
  const parts: string[] = ["# Qirtas sessions\n"];
  let count = 0;

  for (const row of rows) {
    try {
      const file = await exportSession(row);
      const body = file.markdown.replace(/^# .*\n+/, "");
      parts.push(`## ${row.title || row.preview || row.id}\n\n${body}`);
      count += 1;
    } catch {
      // Skip a transcript that vanished between listing and export.
    }
  }

  return {
    filename: `cersei-sessions-${stamp()}.md`,
    markdown: parts.join("\n"),
    count,
  };
}

export function clearTranscripts(): number {
  if (typeof window === "undefined") return 0;
  const keys = ["cersei-transcripts", "cersei-session-titles"];
  let removed = 0;
  for (const key of keys) {
    if (window.localStorage.getItem(key) !== null) {
      window.localStorage.removeItem(key);
      removed += 1;
    }
  }
  return removed;
}

export function clearLocalData(): number {
  const entries = storedEntries();
  for (const entry of entries) window.localStorage.removeItem(entry.key);
  return entries.length;
}

export type RestoreResult = { restored: number; skipped: number };

/** Writes the local half of a backup back. Sessions are Rust-owned. */
export function restoreBackup(raw: string): RestoreResult {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("invalid-backup");
  }
  const record = parsed as Partial<BackupFile>;
  if (
    (record.app !== "qirtas" && record.app !== "cersei") ||
    !record.local ||
    typeof record.local !== "object"
  ) {
    throw new Error("invalid-backup");
  }

  let restored = 0;
  let skipped = 0;
  for (const [key, value] of Object.entries(record.local)) {
    if (!key.startsWith(PREFIX) || typeof value !== "string") {
      skipped += 1;
      continue;
    }
    window.localStorage.setItem(key, value);
    restored += 1;
  }
  return { restored, skipped };
}
