export type DiffLine = {
  kind: "same" | "add" | "remove";
  text: string;
};

const MAX_LINES = 1500;

/**
 * Line diff for the file editor's "changes" view.
 *
 * LCS tables are quadratic, so long files fall back to "whole file replaced"
 * instead of allocating a matrix the renderer cannot afford.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const left = before.replace(/\n$/, "").split("\n");
  const right = after.replace(/\n$/, "").split("\n");

  if (left.length > MAX_LINES || right.length > MAX_LINES) {
    return [
      ...left.map((text) => ({ kind: "remove" as const, text })),
      ...right.map((text) => ({ kind: "add" as const, text })),
    ];
  }

  const rows = left.length;
  const cols = right.length;
  const table: number[][] = Array.from({ length: rows + 1 }, () =>
    new Array<number>(cols + 1).fill(0),
  );

  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i][j] =
        left[i] === right[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (left[i] === right[j]) {
      out.push({ kind: "same", text: left[i] });
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push({ kind: "remove", text: left[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: right[j] });
      j += 1;
    }
  }
  while (i < rows) {
    out.push({ kind: "remove", text: left[i] });
    i += 1;
  }
  while (j < cols) {
    out.push({ kind: "add", text: right[j] });
    j += 1;
  }

  return out;
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "remove") removed += 1;
  }
  return { added, removed };
}

/* ------------------------------------------------------------------ */
/* Side-by-side (before/after) split diff                              */
/* ------------------------------------------------------------------ */

export type SplitDiffRow = {
  beforeNum: number | null;
  beforeText: string | null;
  beforeKind: "context" | "remove" | null;
  afterNum: number | null;
  afterText: string | null;
  afterKind: "context" | "add" | null;
  /** Index of the hunk this row belongs to. */
  hunk: number;
};

export type SplitDiff = {
  rows: SplitDiffRow[];
  /** First row index of each hunk, in order. */
  hunks: { header: string; firstRow: number }[];
  added: number;
  removed: number;
  binary: boolean;
};

/**
 * Parses a unified diff (`git diff` output) into side-by-side rows: context
 * lines appear on both sides, and each removed block is paired row-by-row
 * with the added block that replaces it.
 */
export function parseUnifiedDiff(text: string): SplitDiff {
  const rows: SplitDiffRow[] = [];
  const hunks: { header: string; firstRow: number }[] = [];
  let added = 0;
  let removed = 0;
  let binary = false;

  let before = 0;
  let after = 0;
  let hunkIndex = -1;
  let pendingRemove: { num: number; text: string }[] = [];
  let pendingAdd: { num: number; text: string }[] = [];

  const flush = () => {
    const count = Math.max(pendingRemove.length, pendingAdd.length);
    for (let i = 0; i < count; i += 1) {
      const rem = pendingRemove[i];
      const add = pendingAdd[i];
      rows.push({
        beforeNum: rem?.num ?? null,
        beforeText: rem?.text ?? null,
        beforeKind: rem ? "remove" : null,
        afterNum: add?.num ?? null,
        afterText: add?.text ?? null,
        afterKind: add ? "add" : null,
        hunk: hunkIndex,
      });
    }
    pendingRemove = [];
    pendingAdd = [];
  };

  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith("@@")) {
      flush();
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      before = match ? Number(match[1]) : 0;
      after = match ? Number(match[2]) : 0;
      hunkIndex += 1;
      hunks.push({ header: raw, firstRow: rows.length });
      continue;
    }
    if (hunkIndex < 0) {
      if (raw.startsWith("Binary files")) binary = true;
      continue;
    }
    if (raw.startsWith("\\")) continue;
    if (raw.startsWith(" ")) {
      flush();
      rows.push({
        beforeNum: before,
        beforeText: raw.slice(1),
        beforeKind: "context",
        afterNum: after,
        afterText: raw.slice(1),
        afterKind: "context",
        hunk: hunkIndex,
      });
      before += 1;
      after += 1;
    } else if (raw.startsWith("-")) {
      removed += 1;
      pendingRemove.push({ num: before, text: raw.slice(1) });
      before += 1;
    } else if (raw.startsWith("+")) {
      added += 1;
      pendingAdd.push({ num: after, text: raw.slice(1) });
      after += 1;
    }
  }
  flush();

  return { rows, hunks, added, removed, binary };
}
