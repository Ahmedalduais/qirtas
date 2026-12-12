import type { DiffLine, EditSpec } from "@/lib/chat-data";

/**
 * Turns an agent file-writing tool call into a diff block. Only the strings the
 * model sent are available, so edits show the removed and added lines without
 * surrounding context; that is enough to review a change at a glance.
 */
const MAX_LINES = 240;

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  const lines = normalized.split("\n");
  // A trailing newline is a terminator, not an extra empty line.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function firstString(
  record: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return null;
}

function replacementLines(oldText: string, newText: string): DiffLine[] {
  const removed = splitLines(oldText);
  const added = splitLines(newText);
  return [
    ...removed.map<DiffLine>((text) => ({ kind: "del", text })),
    ...added.map<DiffLine>((text) => ({ kind: "add", text })),
  ];
}

function capLines(lines: DiffLine[]): { lines: DiffLine[]; dropped: number } {
  if (lines.length <= MAX_LINES) return { lines, dropped: 0 };
  return {
    lines: [
      ...lines.slice(0, MAX_LINES),
      { kind: "context", text: `… ${lines.length - MAX_LINES} more lines` },
    ],
    dropped: lines.length - MAX_LINES,
  };
}

/** Parses a unified diff (`*** Begin Patch` or `--- a/file` form) line by line. */
/** New-file line number from the first `@@ -a,b +c,d @@` hunk. */
function patchNewStart(patch: string): number | undefined {
  for (const raw of patch.split(/\r?\n/)) {
    if (!raw.startsWith("@@")) continue;
    const match = /\+(\d+)/.exec(raw);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function patchLines(patch: string): { lines: DiffLine[]; added: number; removed: number } {
  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;

  for (const raw of patch.split(/\r?\n/)) {
    if (
      raw.startsWith("***") ||
      raw.startsWith("diff ") ||
      raw.startsWith("index ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ")
    ) {
      continue;
    }
    if (raw.startsWith("@@")) {
      lines.push({ kind: "hunk", text: raw });
      continue;
    }
    if (raw.startsWith("+")) {
      added += 1;
      lines.push({ kind: "add", text: raw.slice(1) });
    } else if (raw.startsWith("-")) {
      removed += 1;
      lines.push({ kind: "del", text: raw.slice(1) });
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "context", text: raw.slice(1) });
    }
  }

  return { lines, added, removed };
}

export function buildEditSpec(name: string, input: unknown): EditSpec | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const normalized = name.replace(/[^a-z]/gi, "").toLowerCase();
  const file =
    firstString(record, ["file_path", "filePath", "path", "notebook_path"]) ??
    "";

  if (normalized === "write" || normalized === "notebookedit") {
    const content = firstString(record, ["content", "new_string", "source"]);
    if (content === null || !file) return null;
    const added = splitLines(content);
    const capped = capLines(
      added.slice(0, MAX_LINES).map<DiffLine>((text) => ({ kind: "add", text })),
    );
    return {
      file,
      additions: added.length,
      deletions: 0,
      line: 1,
      lines: [
        { kind: "hunk", text: `@@ write · +${added.length} @@` },
        ...capped.lines,
      ],
    };
  }

  if (normalized === "multiedit") {
    if (!file || !Array.isArray(record.edits)) return null;
    const lines: DiffLine[] = [];
    let additions = 0;
    let deletions = 0;

    record.edits.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") return;
      const edit = raw as Record<string, unknown>;
      const oldText = firstString(edit, ["old_string", "oldString", "old_str"]) ?? "";
      const newText = firstString(edit, ["new_string", "newString", "new_str"]) ?? "";
      const delta = replacementLines(oldText, newText);
      additions += splitLines(newText).length;
      deletions += splitLines(oldText).length;
      lines.push({ kind: "hunk", text: `@@ edit ${index + 1} @@` }, ...delta);
    });

    if (lines.length === 0) return null;
    const capped = capLines(lines);
    return { file, additions, deletions, lines: capped.lines };
  }

  if (normalized === "applypatch" || normalized === "apply_patch") {
    const patch = firstString(record, ["patch", "diff", "input"]);
    if (patch === null) return null;
    const parsed = patchLines(patch);
    if (parsed.lines.length === 0) return null;
    return {
      file: file || firstString(record, ["summary", "description"]) || "patch",
      additions: parsed.added,
      deletions: parsed.removed,
      line: patchNewStart(patch),
      lines: capLines(parsed.lines).lines,
    };
  }

  if (normalized !== "edit" && normalized !== "multiedit") return null;
  if (!file) return null;

  const oldText =
    firstString(record, ["old_string", "oldString", "old_str", "old", "search"]) ??
    "";
  const newText =
    firstString(record, ["new_string", "newString", "new_str", "new", "replace"]) ??
    "";
  if (!oldText && !newText) return null;

  const delta = replacementLines(oldText, newText);
  const capped = capLines(delta);
  return {
    file,
    additions: splitLines(newText).length,
    deletions: splitLines(oldText).length,
    lines: [
      {
        kind: "hunk",
        text: `@@ -${splitLines(oldText).length} +${splitLines(newText).length} @@`,
      },
      ...capped.lines,
    ],
  };
}
