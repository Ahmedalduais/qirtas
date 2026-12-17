import type { TKey } from "@/lib/i18n";

/* ------------------------------------------------------------------ */
/* Agents & models                                                     */
/* ------------------------------------------------------------------ */

export type Agent = {
  id: string;
  name: string;
  nameKey: TKey;
  roleKey: TKey;
  short: string;
};

export const agents: Agent[] = [
  {
    id: "planner",
    name: "Planner",
    nameKey: "agent.planner",
    roleKey: "agent.role.planner",
    short: "PL",
  },
  {
    id: "researcher",
    name: "Researcher",
    nameKey: "agent.researcher",
    roleKey: "agent.role.researcher",
    short: "RS",
  },
  {
    id: "coder",
    name: "Coder",
    nameKey: "agent.coder",
    roleKey: "agent.role.coder",
    short: "CD",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    nameKey: "agent.reviewer",
    roleKey: "agent.role.reviewer",
    short: "RV",
  },
  {
    id: "tester",
    name: "Tester",
    nameKey: "agent.tester",
    roleKey: "agent.role.tester",
    short: "TS",
  },
  {
    id: "docs",
    name: "Docs",
    nameKey: "agent.docs",
    roleKey: "agent.role.docs",
    short: "DC",
  },
];

export type Model = {
  id: string;
  name: string;
  provider: string;
  context: string;
};

export const models: Model[] = [
  { id: "gpt-5.1", name: "GPT-5.1", provider: "OpenAI", context: "400k" },
  {
    id: "claude-opus-4.5",
    name: "Claude Opus 4.5",
    provider: "Anthropic",
    context: "200k",
  },
  {
    id: "gemini-3-pro",
    name: "Gemini 3 Pro",
    provider: "Google",
    context: "1M",
  },
  { id: "deepseek-v4", name: "DeepSeek V4", provider: "DeepSeek", context: "128k" },
  { id: "local-qwen3", name: "Qwen3 32B", provider: "Local", context: "32k" },
];

/* ------------------------------------------------------------------ */
/* Diffs                                                               */
/* ------------------------------------------------------------------ */

export type DiffKind = "hunk" | "context" | "add" | "del";

export type DiffLine = {
  kind: DiffKind;
  text: string;
};

export type EditSpec = {
  file: string;
  additions: number;
  deletions: number;
  /** First changed line in the new file, when the tool reported it. */
  line?: number;
  lines: DiffLine[];
};

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

export type ToolStatus = "pending" | "running" | "success" | "denied" | "error";

export type ChatMessage = (
  | {
      id: string;
      kind: "user";
      text?: string;
      textKey?: TKey;
      /**
       * Files sent with the message. Image bytes are kept in-memory for the
       * thumbnail preview and stripped before persistence (see chat-cache).
       */
      attachments?: { name: string; mime: string; data?: string }[];
      /** True while the message waits for the current turn to finish. */
      queued?: boolean;
      time: string;
    }
  | {
      id: string;
      kind: "assistant";
      text?: string;
      textKey?: TKey;
      /** True while text is still streaming from the model. */
      streaming?: boolean;
      time: string;
    }
  | {
      id: string;
      kind: "reasoning";
      seconds: number;
      running: boolean;
      text?: string;
      thoughtKey?: TKey;
      time: string;
    }
  | {
      id: string;
      kind: "edit";
      spec: EditSpec;
      applying: boolean;
      /** Runtime tool that produced the diff (`Write`, `Edit`, `ApplyPatch`). */
      toolName?: string;
      time: string;
    }
  | {
      id: string;
      kind: "tool";
      command: string;
      /** One-line target: path, pattern, command or URL. */
      detail?: string;
      /** Line range for a `Read` call, e.g. `1-120`. */
      range?: string;
      /** Short result summary, translated in the UI. */
      metaKey?: TKey;
      metaCount?: number;
      /** Raw tool name reported by the runtime. */
      toolName?: string;
      /** Structured result metadata (skill name/format, ranges, …). */
      metadata?: Record<string, unknown> | null;
      /** Compression savings, when the runtime compacted the output. */
      compression?: {
        beforeBytes: number;
        afterBytes: number;
        beforeLines: number;
        afterLines: number;
        savingsPct: number;
      } | null;
      status: ToolStatus;
      output?: string;
      duration?: string;
      time: string;
    }
  | {
      id: string;
      kind: "error";
      text: string;
      time: string;
    }
  | {
      id: string;
      kind: "notice";
      text?: string;
      textKey?: TKey;
      time: string;
    }
) & {
  /** Epoch milliseconds; drives durations and ordering. */
  at?: number;
  /** Epoch milliseconds when a running step finished. */
  endedAt?: number;
  /** Assistant turn reported by the runtime; groups one burst of work. */
  turn?: number;
  /** Agent profile that produced this reply, stamped when it finishes. */
  agent?: string;
  /** Model id that produced this reply, stamped when it finishes. */
  model?: string;
  /** Tokens the whole reply consumed, summed over its model turns. */
  tokens?: number;
};

/* ------------------------------------------------------------------ */
/* Tasks                                                               */
/* ------------------------------------------------------------------ */

export type TaskStatus = "done" | "active" | "todo";

export type Task = {
  id: string;
  /** Literal text supplied by the runtime's todo list. */
  label?: string;
  /** Present-continuous wording for the task that is running now. */
  activeLabel?: string;
  labelKey?: TKey;
  status: TaskStatus;
};

/* ------------------------------------------------------------------ */
/* Approval & question                                                 */
/* ------------------------------------------------------------------ */

export type ApprovalRequest = {
  id: string;
  command: string;
  agentId: string;
  time: string;
  /** Rust-side id used to answer the permission request. */
  requestId?: string;
  toolName?: string;
  /** Runtime's one-line reason for the request. */
  description?: string;
  /** Permission level reported by the runtime (read-only, write, execute…). */
  level?: string;
};

export type QuestionOption = {
  id: string;
  labelKey: TKey;
  descKey: TKey;
};

export type QuestionItem = {
  id: string;
  promptKey: TKey;
  options: QuestionOption[];
};

export type AgentQuestion = {
  id: string;
  agentId: string;
  items: QuestionItem[];
};

export function findAgent(id: string): Agent {
  return agents.find((agent) => agent.id === id) ?? agents[2];
}
