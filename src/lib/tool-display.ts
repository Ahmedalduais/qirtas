import type { TKey } from "@/lib/i18n";

/**
 * One tool call, described for the transcript. The runtime reports cersei tool
 * names (`Read`, `Grep`, `PowerShell`, `filesystem__read_file`…), so the UI has
 * to group them into the handful of actions a user recognises. Doing it here
 * keeps the timeline, the live status line and the approval card consistent.
 */
export type ToolActionKind =
  | "read"
  | "search"
  | "write"
  | "edit"
  | "run"
  | "fetch"
  | "plan"
  | "task"
  | "skill"
  | "ask"
  | "lsp"
  | "mcp"
  | "other";

export type ToolAction = {
  kind: ToolActionKind;
  /** Completed-state label (`Read`, `Edited`, `Search`…). */
  labelKey: TKey;
  /** Present-continuous label used while the call is running. */
  liveKey: TKey;
};

const ACTIONS: Record<ToolActionKind, ToolAction> = {
  read: {
    kind: "read",
    labelKey: "tool.action.read",
    liveKey: "tool.live.read",
  },
  search: {
    kind: "search",
    labelKey: "tool.action.search",
    liveKey: "tool.live.search",
  },
  write: {
    kind: "write",
    labelKey: "tool.action.write",
    liveKey: "tool.live.write",
  },
  edit: {
    kind: "edit",
    labelKey: "tool.action.edit",
    liveKey: "tool.live.edit",
  },
  run: {
    kind: "run",
    labelKey: "tool.action.run",
    liveKey: "tool.live.run",
  },
  fetch: {
    kind: "fetch",
    labelKey: "tool.action.fetch",
    liveKey: "tool.live.fetch",
  },
  plan: {
    kind: "plan",
    labelKey: "tool.action.plan",
    liveKey: "tool.live.plan",
  },
  task: {
    kind: "task",
    labelKey: "tool.action.task",
    liveKey: "tool.live.task",
  },
  skill: {
    kind: "skill",
    labelKey: "tool.action.skill",
    liveKey: "tool.live.skill",
  },
  ask: {
    kind: "ask",
    labelKey: "tool.action.question",
    liveKey: "tool.live.ask",
  },
  lsp: {
    kind: "lsp",
    labelKey: "tool.action.lsp",
    liveKey: "tool.live.lsp",
  },
  mcp: {
    kind: "mcp",
    labelKey: "tool.action.mcp",
    liveKey: "tool.live.mcp",
  },
  other: {
    kind: "other",
    labelKey: "tool.action.run",
    liveKey: "tool.live.other",
  },
};

const READ_TOOLS = new Set([
  "read",
  "fileread",
  "readfile",
  "readmultiple",
  "readfiles",
  "view",
]);

const SEARCH_TOOLS = new Set([
  "grep",
  "glob",
  "codesearch",
  "search",
  "find",
  "ripgrep",
  "rg",
]);

const WRITE_TOOLS = new Set(["write", "filewrite", "writefile", "createfile"]);

const EDIT_TOOLS = new Set([
  "edit",
  "multiedit",
  "applypatch",
  "notebookedit",
  "replace",
  "strreplace",
]);

const RUN_TOOLS = new Set([
  "bash",
  "powershell",
  "shell",
  "execute",
  "executecommand",
  "runcommand",
  "terminal",
  "cmd",
]);

const FETCH_TOOLS = new Set(["webfetch", "websearch", "fetch", "httpget"]);

const PLAN_TOOLS = new Set([
  "todowrite",
  "todo",
  "enterplanmode",
  "exitplanmode",
  "plan",
]);

const TASK_TOOLS = new Set([
  "sendmessage",
  "delegate",
  "subagent",
  "taskcreate",
  "taskget",
  "taskupdate",
  "tasklist",
  "taskstop",
  "taskoutput",
]);

const ASK_TOOLS = new Set(["askuser", "askuserquestion", "question", "ask"]);

const LSP_TOOLS = new Set(["lsp", "language", "diagnostics"]);

function normalizeName(name: string | undefined): string {
  return (name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Maps a runtime tool name to the action shown in the transcript. */
export function toolAction(name: string | undefined): ToolAction {
  // MCP tools are prefixed `<server>__<tool>`; the server boundary matters more
  // than what the remote tool happens to do.
  if (name?.includes("__")) return ACTIONS.mcp;

  const normalized = normalizeName(name);
  if (!normalized) return ACTIONS.other;
  if (READ_TOOLS.has(normalized)) return ACTIONS.read;
  if (SEARCH_TOOLS.has(normalized)) return ACTIONS.search;
  if (WRITE_TOOLS.has(normalized)) return ACTIONS.write;
  if (EDIT_TOOLS.has(normalized)) return ACTIONS.edit;
  if (RUN_TOOLS.has(normalized)) return ACTIONS.run;
  if (FETCH_TOOLS.has(normalized)) return ACTIONS.fetch;
  if (PLAN_TOOLS.has(normalized)) return ACTIONS.plan;
  if (TASK_TOOLS.has(normalized)) return ACTIONS.task;
  if (ASK_TOOLS.has(normalized)) return ACTIONS.ask;
  if (LSP_TOOLS.has(normalized)) return ACTIONS.lsp;
  if (normalized === "skill") return ACTIONS.skill;
  return ACTIONS.other;
}

function recordOf(input: unknown): Record<string, unknown> | null {
  return input && typeof input === "object"
    ? (input as Record<string, unknown>)
    : null;
}

function firstString(
  record: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function clamp(text: string, limit = 140): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

const PATH_KEYS = ["file_path", "filePath", "path", "file", "notebook_path"];
const COMMAND_KEYS = ["command", "cmd", "script", "input"];

/**
 * The one line that identifies a call: a path for file tools, the pattern for
 * a search, the command for a shell call. This is what opencode puts next to
 * the action label instead of dumping the whole tool output.
 */
export function toolTarget(name: string, input: unknown): string {
  const record = recordOf(input);
  if (!record) return typeof input === "string" ? clamp(input) : "";
  const action = toolAction(name);

  switch (action.kind) {
    case "read":
    case "write":
    case "edit": {
      return clamp(firstString(record, PATH_KEYS) ?? "");
    }
    case "search": {
      const pattern = firstString(record, ["pattern", "query", "search"]) ?? "";
      const scope = firstString(record, ["path", "glob", "include"]);
      return clamp(scope ? `${pattern} · ${scope}` : pattern);
    }
    case "run":
      return clamp(firstString(record, COMMAND_KEYS) ?? "");
    case "fetch":
      return clamp(firstString(record, ["url", "uri", "query"]) ?? "");
    case "skill":
      return clamp(firstString(record, ["skill", "name"]) ?? "");
    case "plan": {
      const todos = record.todos;
      return Array.isArray(todos) ? `${todos.length}` : "";
    }
    case "ask": {
      const questions = record.questions;
      if (Array.isArray(questions) && questions[0] && typeof questions[0] === "object") {
        return clamp(
          firstString(questions[0] as Record<string, unknown>, [
            "question",
            "prompt",
            "header",
          ]) ?? "",
        );
      }
      return clamp(firstString(record, ["question", "prompt"]) ?? "");
    }
    case "mcp": {
      const tool = name.split("__").slice(1).join("__");
      return clamp(tool || name);
    }
    default: {
      const fallback = firstString(record, [
        "description",
        "prompt",
        "task",
        "query",
      ]);
      if (fallback) return clamp(fallback);
      const json = JSON.stringify(input);
      return json.length > 140 ? `${json.slice(0, 140)}…` : json;
    }
  }
}

function formatRange(start: number, end?: number): string {
  if (end === undefined || end <= start) return `${start}`;
  return `${start}-${end}`;
}

/**
 * Line range for a `Read` call. The tool prints `cat -n` style output, so the
 * first and last numbered line are authoritative; the input offset/limit are a
 * fallback while the call is still running.
 */
export function readLineRange(
  input: unknown,
  output?: string,
): string | undefined {
  if (output) {
    const numbers: number[] = [];
    const pattern = /^\s*(\d+)\t/gm;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(output)) !== null) {
      numbers.push(Number(match[1]));
    }
    if (numbers.length > 0) {
      return formatRange(numbers[0], numbers[numbers.length - 1]);
    }
  }

  const record = recordOf(input);
  if (!record) return undefined;
  const offset =
    typeof record.offset === "number" && Number.isFinite(record.offset)
      ? Math.max(0, record.offset)
      : 0;
  const limit =
    typeof record.limit === "number" && Number.isFinite(record.limit)
      ? Math.max(0, record.limit)
      : undefined;

  if (limit !== undefined && limit > 0) {
    return formatRange(offset + 1, offset + limit);
  }
  if (offset > 0) return formatRange(offset + 1);
  return undefined;
}

export type ToolMeta = { key: TKey; count: number };

/** A short result summary (`12 lines`, `3 matches`) for the collapsed row. */
export function toolResultMeta(
  name: string,
  output: string | undefined,
): ToolMeta | null {
  if (!output) return null;
  const action = toolAction(name);
  const lines = output.split(/\r?\n/).filter((line) => line.trim());

  if (action.kind === "read") {
    const numbered = output.match(/^\s*\d+\t/gm)?.length ?? 0;
    return { key: "tool.meta.lines", count: numbered || lines.length };
  }
  if (action.kind === "search") {
    const files = normalizeName(name) === "glob";
    if (/no (matches|files)/i.test(output)) {
      return { key: files ? "tool.meta.files" : "tool.meta.matches", count: 0 };
    }
    return {
      key: files ? "tool.meta.files" : "tool.meta.matches",
      count: lines.length,
    };
  }
  return null;
}
