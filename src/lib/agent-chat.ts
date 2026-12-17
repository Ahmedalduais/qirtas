import { useCallback, useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  agentCancel,
  agentInject,
  agentRespondPermission,
  agentRespondQuestion,
  agentRewind,
  agentSetPlanMode,
  agentStart,
  agentStatus,
  onAgentEvent,
  providerConfigFrom,
  runtimeConfigFrom,
  type AgentAttachment,
  type AgentEvent,
  type AgentPermissionDecision,
  type AgentPermissionLevel,
  type AgentQuestionItem,
  type AgentUsage,
} from "@/lib/agent";
import type { AgentSettings } from "@/lib/agent-settings";
import {
  normalizeProfile,
  type ProfileProposal,
} from "@/lib/agent-profiles";
import type { Provider } from "@/lib/providers";
import { formatNumber } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { buildEditSpec } from "@/lib/agent-diff";
import {
  readLineRange,
  toolAction,
  toolResultMeta,
  toolTarget,
} from "@/lib/tool-display";
import { readChatSnapshot, writeChatSnapshot } from "@/lib/chat-cache";
import { isNativeFs } from "@/lib/fs";
import { loadResumeMessages, type SessionEntry } from "@/lib/sessions";
import { logEvent } from "@/lib/app-log";
import type { ApprovalRequest, ChatMessage, Task } from "@/lib/chat-data";

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Stable Rust session id for a chat pane. */
export function agentSessionId(paneId: string) {
  return `agent-${paneId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

/**
 * The session id a pane should talk to.
 *
 * A pane that was opened from a saved session carries that session's id, so the
 * runtime reuses the transcript on disk instead of starting an empty one.
 * Everything else falls back to the pane-derived id used by live chats.
 */
export function resolveAgentSessionId(paneId: string, stored?: string | null) {
  const candidate = stored?.trim();
  return candidate && candidate.startsWith("agent-")
    ? candidate
    : agentSessionId(paneId);
}

/**
 * Starts a turn, waiting for the runtime to clear the previous one.
 *
 * `complete` reaches the UI a few milliseconds before the runtime flips its
 * `running` flag, so a message typed in that window is rejected as "already
 * running". Retry instead of showing a spurious error.
 */
async function startWhenIdle(request: Parameters<typeof agentStart>[0]) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await agentStart(request);
    } catch (error) {
      // ~1.8s total: enough for the runtime to drain the queue and write the
      // transcript of the turn that just ended, without hiding a real failure.
      if (attempt >= 12 || !errorText(error).includes("already running")) {
        throw error;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
  }
}

let messageSeq = 0;

function nextMessageId(prefix: string) {
  messageSeq += 1;
  return `${prefix}-${messageSeq}`;
}

function timeNow() {
  return new Date().toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(ms: number) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function errorText(error: unknown) {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

const INPUT_KEYS = [
  "command",
  "file_path",
  "path",
  "pattern",
  "query",
  "url",
  "task",
  "description",
  "prompt",
  "notebook_path",
];

/** Picks the most useful field of a tool call for the one-line summary. */
export function describeToolInput(name: string, input: unknown): string {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    for (const key of INPUT_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    const json = JSON.stringify(input);
    return json.length > 180 ? `${json.slice(0, 180)}…` : json;
  }
  return name;
}

const TODO_TOOLS = new Set(["todowrite", "todo"]);

/**
 * Plan bookkeeping. `TodoWrite` already drives the tasks card, and entering or
 * leaving plan mode is internal state, so neither needs a transcript row of its
 * own next to the agent badge.
 */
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
 * `TodoWrite` sends the complete list on every call, so the panel can be
 * replaced wholesale instead of diffed. Returns null for other tools.
 */
export function tasksFromToolInput(name: string, input: unknown): Task[] | null {
  const normalized = name.replace(/[^a-z]/gi, "").toLowerCase();
  if (!TODO_TOOLS.has(normalized)) return null;

  let parsed: unknown = input;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;

  const todos = (parsed as { todos?: unknown }).todos;
  if (!Array.isArray(todos)) return null;

  const tasks: Task[] = [];
  todos.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") return;
    const record = raw as Record<string, unknown>;
    const label =
      typeof record.content === "string" ? record.content.trim() : "";
    if (!label) return;
    const activeLabel =
      typeof record.activeForm === "string"
        ? record.activeForm.trim()
        : typeof record.active_form === "string"
          ? record.active_form.trim()
          : "";
    const status =
      record.status === "completed"
        ? "done"
        : record.status === "in_progress"
          ? "active"
          : "todo";
    tasks.push({
      id: `todo-${index}`,
      label,
      activeLabel: activeLabel || undefined,
      status,
    });
  });

  return tasks;
}

const RESUME_MARKER = "[Resume interrupted work]";

/**
 * Builds the continuation prompt sent after a disconnect or stop.
 *
 * The runtime history already holds the original request and every tool
 * result up to the interruption, so retry must NOT rewind/replay the first
 * prompt (that is what made the agent redo finished steps). Instead the
 * model is told exactly where it stopped and which steps remain.
 */
export function buildResumePrompt(original: string, tasks: Task[]): string {
  const lines: string[] = [RESUME_MARKER, ""];
  lines.push(
    "The previous attempt was interrupted (connection lost or stopped) before finishing.",
    "Continue the SAME request from where it stopped. Do not restart from the beginning and do not redo steps that are already done — their results are in the conversation above.",
    "",
  );
  const done = tasks.filter((task) => task.status === "done");
  const active = tasks.filter((task) => task.status === "active");
  const todo = tasks.filter((task) => task.status === "todo");
  if (done.length > 0) {
    lines.push("Already completed (do not redo):");
    done.forEach((task) => lines.push(`- [done] ${task.label}`));
    lines.push("");
  }
  if (active.length > 0) {
    lines.push("Interrupted step — start here:");
    active.forEach((task) => lines.push(`- [active] ${task.label}`));
    lines.push("");
  }
  if (todo.length > 0) {
    lines.push("Still remaining after that:");
    todo.forEach((task) => lines.push(`- [todo] ${task.label}`));
    lines.push("");
  }
  if (tasks.length === 0) {
    lines.push(
      "No task list was recorded. Re-read the conversation above, check which steps already produced results, and continue with the next unfinished step.",
      "",
    );
  }
  lines.push(`Original request: ${original}`);
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Hook                                                                */
/* ------------------------------------------------------------------ */

/** One hook run reported by the runtime, kept for the in-chat hooks log. */
export type HookEntry = {
  id: string;
  hook: string;
  event: string;
  blocked: boolean;
  reason?: string;
  time: string;
};

/** A pending `AskUserQuestion` from the runtime. */
export type AgentQuestionRequest = {
  id: string;
  requestId: string;
  questions: AgentQuestionItem[];
  time: string;
};

type UseAgentChatOptions = {
  paneId: string;
  /**
   * Saved session this pane was opened from. Only used when it is a runtime id
   * (`agent-…`), so a resumed chat keeps the model context it was saved with.
   */
  sessionId?: string;
  workspacePath: string;
  provider: Provider;
  settings: AgentSettings;
  language?: "en" | "ar";
  /** Selected profile: used for labels, snapshots, and approvals. */
  profileId?: string;
  profileName?: string;
};

export function useAgentChat({
  paneId,
  sessionId: storedSessionId,
  workspacePath,
  provider,
  settings,
  language,
  profileId,
  profileName,
}: UseAgentChatOptions) {
  const { t } = useI18n();
  const sessionId = resolveAgentSessionId(paneId, storedSessionId);

  const [messages, setMessages] = useState<ChatMessage[]>(
    () => readChatSnapshot(paneId)?.messages ?? [],
  );
  const [tasks, setTasks] = useState<Task[]>(
    () => readChatSnapshot(paneId)?.tasks ?? [],
  );
  const [busy, setBusyState] = useState(false);
  const [approvals, setApprovalsState] = useState<ApprovalRequest[]>([]);
  const [approval, setApprovalState] = useState<ApprovalRequest | null>(null);
  const [question, setQuestion] = useState<AgentQuestionRequest | null>(null);
  const [usage, setUsage] = useState<AgentUsage | null>(null);
  const [providerName, setProviderName] = useState<string>(provider.kind);
  const [modelName, setModelName] = useState(provider.model);
  const [stopReason, setStopReason] = useState<string | null>(null);
  /** Prompt of the turn that failed, so the user can retry it verbatim. */
  const [failedPrompt, setFailedPrompt] = useState<string | null>(null);
  /** Turn number reported by the runtime, zero before the first turn. */
  const [turn, setTurn] = useState(0);
  const [context, setContext] = useState<{
    pct: number;
    state: "normal" | "warning" | "critical";
  } | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [subagents, setSubagents] = useState<
    { id: string; prompt: string; running: boolean }[]
  >([]);
  const [hooks, setHooks] = useState<HookEntry[]>([]);
  const [proposal, setProposal] = useState<ProfileProposal | null>(null);
  /** True while the session is in enforced plan mode. */
  const [planMode, setPlanMode] = useState(false);
  /** A plan-mode turn finished, so there is a plan waiting for approval. */
  const [planReady, setPlanReady] = useState(false);
  /** Runtime notice such as a retry or an MCP server starting. */
  const [status, setStatus] = useState<string | null>(null);
  /**
   * Live image-generation progress (0–100) while an image job polls, else
   * null. Rendered as the pulsing placeholder box in the transcript; kept
   * apart from `status` so the percent lives in the box, not the status line.
   */
  const [imageProgress, setImageProgress] = useState<number | null>(null);

  const busyRef = useRef(false);
  /** Latest task list, readable from event handlers without stale closures. */
  const tasksRef = useRef<Task[]>(readChatSnapshot(paneId)?.tasks ?? []);
  /** The user's own last prompt, kept apart from internal resume prompts. */
  const basePromptRef = useRef<string | null>(null);
  const lastPrompt = useRef<string | null>(null);
  const lastAttachments = useRef<AgentAttachment[] | null>(null);
  const approvalRef = useRef<ApprovalRequest | null>(null);
  const approvalsRef = useRef<ApprovalRequest[]>([]);
  const assistantId = useRef<string | null>(null);
  const reasoningId = useRef<string | null>(null);
  const reasoningStarted = useRef(0);
  const toolMessageIds = useRef(new Map<string, string>());
  /** Tool calls whose approval card is open; their row shows "waiting". */
  const pendingToolIds = useRef(new Set<string>());
  const editMessageIds = useRef(new Map<string, string>());
  const queuedIds = useRef<string[]>([]);
  const turnText = useRef(false);
  /** Latest runtime turn, stamped on every transcript row it produces. */
  const turnRef = useRef(0);

  const providerRef = useRef(provider);
  const settingsRef = useRef(settings);
  const workspaceRef = useRef(workspacePath);
  const languageRef = useRef(language);
  const planModeRef = useRef(false);
  /** Agent label and model that answered, stamped onto the finished reply. */
  const agentNameRef = useRef(profileName ?? "");
  const modelRef = useRef(provider.model);
  /** Tokens accumulated across the model turns of the current prompt. */
  const turnTokens = useRef(0);

  useEffect(() => {
    providerRef.current = provider;
    settingsRef.current = settings;
    workspaceRef.current = workspacePath;
    languageRef.current = language;
    agentNameRef.current = profileName ?? "";
    if (!modelRef.current) modelRef.current = provider.model;
  }, [provider, settings, workspacePath, language, profileName]);

  const setBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusyState(value);
  }, []);

  const updateTasks = useCallback((next: Task[]) => {
    tasksRef.current = next;
    setTasks(next);
  }, []);

  const setApprovals = useCallback((next: ApprovalRequest[]) => {
    approvalsRef.current = next;
    const head = next[0] ?? null;
    approvalRef.current = head;
    setApprovalsState(next);
    setApprovalState(head);
  }, []);

  const enqueueApproval = useCallback(
    (request: ApprovalRequest) => {
      if (
        approvalsRef.current.some(
          (entry) => (entry.requestId ?? entry.id) === request.requestId,
        )
      ) {
        return;
      }
      setApprovals([...approvalsRef.current, request]);
    },
    [setApprovals],
  );

  const resolveApproval = useCallback(
    (requestId: string) => {
      setApprovals(
        approvalsRef.current.filter(
          (entry) => (entry.requestId ?? entry.id) !== requestId,
        ),
      );
    },
    [setApprovals],
  );

  const append = useCallback((message: ChatMessage) => {
    setMessages((current) => [...current, message]);
  }, []);

  const touch = useCallback(
    (id: string, update: (message: ChatMessage) => ChatMessage) => {
      setMessages((current) =>
        current.map((message) => (message.id === id ? update(message) : message)),
      );
    },
    [],
  );

  const appendError = useCallback(
    (error: unknown) => {
      append({
        id: nextMessageId("error"),
        kind: "error",
        text: errorText(error),
        time: timeNow(),
      });
    },
    [append],
  );

  const clearQueued = useCallback(() => {
    const pending = queuedIds.current;
    if (pending.length === 0) return;
    const ids = new Set(pending);
    queuedIds.current = [];
    const notice: ChatMessage = {
      id: nextMessageId("notice"),
      kind: "notice",
      text: t("agent.injectDropped", {
        count: formatNumber(pending.length),
      }),
      time: timeNow(),
    };
    // The runtime dropped these follow-ups instead of running them after the
    // failed turn. Say so instead of leaving a message that looks sent.
    setMessages((current) => [
      ...current.map((message) =>
        message.kind === "user" && ids.has(message.id)
          ? { ...message, queued: false }
          : message,
      ),
      notice,
    ]);
  }, [t]);

  const resetTurn = useCallback(() => {
    assistantId.current = null;
    reasoningId.current = null;
    toolMessageIds.current.clear();
    editMessageIds.current.clear();
    turnText.current = false;
  }, []);

  const stopReasoning = useCallback(() => {
    const id = reasoningId.current;
    if (!id) return;
    const seconds = Math.max(
      1,
      Math.round((Date.now() - reasoningStarted.current) / 1000),
    );
    touch(id, (message) =>
      message.kind === "reasoning"
        ? { ...message, running: false, seconds, endedAt: Date.now() }
        : message,
    );
    reasoningId.current = null;
  }, [touch]);

  const ensureAssistant = useCallback(() => {
    if (assistantId.current) return assistantId.current;
    const id = nextMessageId("assistant");
    assistantId.current = id;
    append({
      id,
      kind: "assistant",
      text: "",
      streaming: true,
      time: timeNow(),
      at: Date.now(),
      turn: turnRef.current,
    });
    return id;
  }, [append]);

  const ensureReasoning = useCallback(() => {
    if (reasoningId.current) return reasoningId.current;
    const id = nextMessageId("reasoning");
    reasoningId.current = id;
    reasoningStarted.current = Date.now();
    append({
      id,
      kind: "reasoning",
      seconds: 0,
      running: true,
      text: "",
      time: timeNow(),
      at: Date.now(),
      turn: turnRef.current,
    });
    return id;
  }, [append]);

  const finalizeTurn = useCallback(() => {
    stopReasoning();
    assistantId.current = null;
    setCompacting(false);
    setStatus(null);
    setImageProgress(null);
    setSubagents((current) =>
      current.some((agent) => agent.running)
        ? current.map((agent) =>
            agent.running ? { ...agent, running: false } : agent,
          )
        : current,
    );
    const tokens = turnTokens.current;
    const agent = agentNameRef.current || undefined;
    const model = modelRef.current || undefined;
    turnTokens.current = 0;
    setMessages((current) =>
      current.map((message) => {
        if (message.kind === "assistant" && message.streaming) {
          return {
            ...message,
            streaming: false,
            endedAt: Date.now(),
            agent,
            model,
            tokens: tokens > 0 ? tokens : undefined,
          };
        }
        if (message.kind === "edit" && message.applying) {
          return { ...message, applying: false, endedAt: Date.now() };
        }
        return message;
      }),
    );
  }, [stopReasoning]);

  /**
   * Streamed deltas are batched per animation frame: providers emit many
   * tiny tokens per second, and applying each one immediately re-rendered
   * (and re-parsed) the whole growing reply every token. Non-delta events
   * flush the queue first so ordering is preserved exactly.
   */
  const deltaQueueRef = useRef<Array<{ type: "text" | "thinking"; delta: string }>>([]);
  const deltaRafRef = useRef<number | null>(null);

  const flushDeltas = useCallback(() => {
    if (deltaRafRef.current !== null) {
      cancelAnimationFrame(deltaRafRef.current);
      deltaRafRef.current = null;
    }
    const pending = deltaQueueRef.current;
    if (pending.length === 0) return;
    deltaQueueRef.current = [];
    for (const item of pending) {
      if (item.type === "text") {
        const id = ensureAssistant();
        touch(id, (message) =>
          message.kind === "assistant"
            ? { ...message, text: `${message.text ?? ""}${item.delta}` }
            : message,
        );
      } else {
        const id = ensureReasoning();
        touch(id, (message) =>
          message.kind === "reasoning"
            ? { ...message, text: `${message.text ?? ""}${item.delta}` }
            : message,
        );
      }
    }
  }, [ensureAssistant, ensureReasoning, touch]);

  const queueDelta = useCallback(
    (type: "text" | "thinking", delta: string) => {
      deltaQueueRef.current.push({ type, delta });
      if (deltaRafRef.current === null) {
        deltaRafRef.current = requestAnimationFrame(() => {
          deltaRafRef.current = null;
          flushDeltas();
        });
      }
    },
    [flushDeltas],
  );

  useEffect(
    () => () => {
      if (deltaRafRef.current !== null) cancelAnimationFrame(deltaRafRef.current);
    },
    [],
  );

  const handleEvent = useCallback(
    (event: AgentEvent) => {
      // Deltas already queued must land before any later event is applied.
      if (event.type !== "textDelta" && event.type !== "thinkingDelta") {
        flushDeltas();
      }
      switch (event.type) {
        case "sessionStarted": {
          // A fresh attempt is running: any stale retry/failure status goes.
          setStatus(null);
          setProviderName(event.provider);
          setModelName(event.model);
          if (event.model) modelRef.current = event.model;
          break;
        }

        case "modelResponse": {
          // The provider may route to a different model than the configured
          // one; keep the usage header honest about what actually answered.
          setStatus(null);
          setModelName(event.model);
          if (event.model) modelRef.current = event.model;
          break;
        }

        case "modelRequest": {
          // Lifecycle noise: the status line and reasoning deltas already show
          // that the model is working, so this needs no transcript entry.
          break;
        }

        case "sessionSaved": {
          // The runtime persists the transcript after every terminal outcome;
          // nothing is left for the UI to do once this arrives.
          break;
        }

        case "textDelta": {
          turnText.current = true;
          // Real content is streaming in; clear any stale retry status and
          // the generation placeholder.
          setStatus(null);
          setImageProgress(null);
          stopReasoning();
          queueDelta("text", event.delta);
          break;
        }

        case "thinkingDelta": {
          setStatus(null);
          queueDelta("thinking", event.delta);
          break;
        }

        case "toolStart": {
          setStatus(null);
          stopReasoning();
          // cersei's plan tools only flip a flag nothing reads; the Rust side
          // enforces the mode, and the UI mirrors it here.
          if (event.name.toLowerCase() === "enterplanmode") {
            planModeRef.current = true;
            setPlanMode(true);
            setPlanReady(false);
          }
          const todos = tasksFromToolInput(event.name, event.input);
          if (todos) updateTasks(todos);
          const spec = buildEditSpec(event.name, event.input);
          if (spec) {
            const editId = nextMessageId("edit");
            editMessageIds.current.set(event.id, editId);
            append({
              id: editId,
              kind: "edit",
              spec,
              applying: true,
              toolName: event.name,
              time: timeNow(),
              at: Date.now(),
              turn: turnRef.current,
            });
          }
          // Text after a visible tool call starts a new assistant block; an
          // invisible bookkeeping call leaves the paragraph intact.
          if (!isSilentTool(event.name)) assistantId.current = null;
          // File writes and edits already render as a diff block; a second
          // tool row for the same call would duplicate the step. Plan
          // bookkeeping is invisible for the same reason: the tasks card and
          // the mode itself already carry it.
          if (!spec && !isSilentTool(event.name)) {
            const detail =
              toolTarget(event.name, event.input) ||
              describeToolInput(event.name, event.input);
            const messageId = nextMessageId("tool");
            toolMessageIds.current.set(event.id, messageId);
            append({
              id: messageId,
              kind: "tool",
              command: detail,
              detail,
              range:
                toolAction(event.name).kind === "read"
                  ? readLineRange(event.input)
                  : undefined,
              toolName: event.name,
              status: pendingToolIds.current.has(event.id) ? "pending" : "running",
              time: timeNow(),
              at: Date.now(),
              turn: turnRef.current,
            });
          }
          break;
        }

        case "toolPermission": {
          // Arrives after `toolStart` and before `permissionRequired`; flip the
          // row so the wait for approval is visible.
          pendingToolIds.current.add(event.id);
          const messageId = toolMessageIds.current.get(event.id);
          if (messageId) {
            touch(messageId, (message) =>
              message.kind === "tool" && message.status === "running"
                ? { ...message, status: "pending" }
                : message,
            );
          }
          break;
        }

        case "toolEnd": {
          pendingToolIds.current.delete(event.id);
          const editId = editMessageIds.current.get(event.id);
          if (editId) {
            editMessageIds.current.delete(event.id);
            if (event.isError) {
              // The tool block below carries the error; an unapplied diff is noise.
              setMessages((current) =>
                current.filter((message) => message.id !== editId),
              );
            } else {
              touch(editId, (message) =>
                message.kind === "edit"
                  ? { ...message, applying: false, endedAt: Date.now() }
                  : message,
              );
            }
          }

          const id = toolMessageIds.current.get(event.id);
          // A successful edit is fully described by its diff block.
          if (!id && editId && !event.isError) break;
          // Todo/plan-mode calls never opened a row; do not add one at the end.
          if (!id && isSilentTool(event.name)) break;
          const meta = event.isError
            ? null
            : toolResultMeta(event.name, event.result);
          const patch = (message: ChatMessage): ChatMessage =>
            message.kind === "tool"
              ? {
                  ...message,
                  status: event.isError ? "error" : "success",
                  // The runtime caps tool results before they cross IPC.
                  output: event.result,
                  duration: formatDuration(event.durationMs),
                  // A finished Read reports the exact lines it returned, which
                  // is more precise than the offset/limit sent with the call.
                  range:
                    toolAction(event.name).kind === "read"
                      ? readLineRange(null, event.result) ?? message.range
                      : message.range,
                  metaKey: meta?.key,
                  metaCount: meta?.count,
                  metadata: event.metadata ?? message.metadata,
                  compression: event.compression ?? message.compression,
                  endedAt: Date.now(),
                }
              : message;

          if (id) {
            touch(id, patch);
          } else {
            append(
              patch({
                id: nextMessageId("tool"),
                kind: "tool",
                command: toolTarget(event.name, {}) || event.name,
                detail: toolTarget(event.name, {}) || event.name,
                toolName: event.name,
                status: "running",
                time: timeNow(),
                at: Date.now(),
                turn: turnRef.current,
              }),
            );
          }
          break;
        }

        case "permissionRequired": {
          logEvent(
            "warn",
            "agent",
            `${event.toolName}: ${event.description}`,
          );
          enqueueApproval({
            id: event.requestId,
            requestId: event.requestId,
            command: describeToolInput(event.toolName, event.toolInput),
            toolName: event.toolName,
            description: event.description,
            level: event.level as AgentPermissionLevel,
            agentId: profileId ?? "architect",
            time: timeNow(),
          });
          break;
        }

        case "questionAsked": {
          setQuestion({
            id: event.requestId,
            requestId: event.requestId,
            // Providers sometimes send option objects ({label|text}) instead
            // of bare strings; normalise so the option chips always render.
            questions: (event.questions ?? []).map((item) => ({
              ...item,
              options: (item.options ?? [])
                .map((option) => {
                  const raw = option as unknown;
                  if (typeof raw === "string") return raw;
                  if (raw && typeof raw === "object") {
                    const record = raw as Record<string, unknown>;
                    const text = record.label ?? record.text;
                    return typeof text === "string" ? text : "";
                  }
                  return "";
                })
                .filter((option) => option.trim().length > 0),
            })),
            time: timeNow(),
          });
          break;
        }

        case "turnStart": {
          turnRef.current = event.turn;
          setTurn(event.turn);
          setCompacting(false);
          break;
        }

        case "tokenWarning": {
          setContext({ pct: event.pctUsed, state: event.state });
          break;
        }

        case "compactStart": {
          setCompacting(true);
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.compactStart", {
              reason: t(
                event.reason === "threshold"
                  ? "agent.compact.threshold"
                  : event.reason === "overflow"
                    ? "agent.compact.overflow"
                    : "agent.compact.manual",
              ),
            }),
            time: timeNow(),
          });
          break;
        }

        case "compactEnd": {
          logEvent(
            "info",
            "agent",
            `compacted to ${event.messagesAfter} messages (freed ${event.tokensFreed} tokens)`,
          );
          setCompacting(false);
          setContext(null);
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.compactEnd", {
              count: formatNumber(event.messagesAfter),
              freed: formatNumber(event.tokensFreed),
            }),
            time: timeNow(),
          });
          break;
        }

        case "subAgentSpawned": {
          logEvent("info", "agent", `subagent ${event.agentId} spawned`);
          setSubagents((current) => [
            ...current,
            { id: event.agentId, prompt: event.prompt, running: true },
          ]);
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.subAgentStart", { id: event.agentId }),
            time: timeNow(),
          });
          break;
        }

        case "subAgentComplete": {
          logEvent(
            "info",
            "agent",
            `subagent ${event.agentId} finished in ${event.turns} turns`,
          );
          setSubagents((current) =>
            current.map((agent) =>
              agent.id === event.agentId ? { ...agent, running: false } : agent,
            ),
          );
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.subAgentEnd", {
              id: event.agentId,
              turns: event.turns,
            }),
            time: timeNow(),
          });
          break;
        }

        case "hookFired": {
          setHooks((current) =>
            [
              ...current,
              {
                id: nextMessageId("hook"),
                hook: event.hook,
                event: event.event,
                blocked: false,
                time: timeNow(),
              },
            ].slice(-40),
          );
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.hookFired", {
              hook: event.hook,
              event: event.event,
            }),
            time: timeNow(),
          });
          break;
        }

        case "hookBlocked": {
          logEvent("warn", "hook", `${event.hook} blocked ${event.event}: ${event.reason}`);
          setHooks((current) =>
            [
              ...current,
              {
                id: nextMessageId("hook"),
                hook: event.hook,
                event: event.event,
                blocked: true,
                reason: event.reason,
                time: timeNow(),
              },
            ].slice(-40),
          );
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.hookBlocked", {
              hook: event.hook,
              event: event.event,
              reason: event.reason,
            }),
            time: timeNow(),
          });
          break;
        }

        case "sessionLoaded": {
          if (event.messageCount > 0) {
            logEvent(
              "info",
              "session",
              `resumed ${event.messageCount} messages`,
            );
            append({
              id: nextMessageId("notice"),
              kind: "notice",
              text: t("agent.sessionLoaded", {
                count: formatNumber(event.messageCount),
              }),
              time: timeNow(),
            });
          }
          break;
        }

        case "turnComplete": {
          stopReasoning();
          setUsage(event.usage);
          setStopReason(event.stopReason);
          // Sum across the model turns of this prompt; the footer reports what
          // the whole reply cost instead of only the last step.
          turnTokens.current += event.usage.totalTokens;
          break;
        }

        case "costUpdate": {
          setUsage((current) => ({
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            totalTokens: event.inputTokens + event.outputTokens,
            costUsd: event.cumulativeCost || current?.costUsd || 0,
          }));
          break;
        }

        case "status": {
          // The runtime tags its own transient-failure retries with
          // `retry:<attempt>/<limit>[:<error>]`. They belong in the single
          // live status line (error + attempt count, OpenCode-style) — never
          // as repeated transcript notices.
          if (event.message.startsWith("retry:")) {
            setImageProgress(null);
            const body = event.message.slice("retry:".length);
            const match = body.match(/^(\d+)\/(\d+)(?::([\s\S]*))?$/);
            if (match) {
              const detail = match[3]?.trim();
              setStatus(
                [
                  t("agent.retryAttempt", {
                    attempt: Number(match[1]),
                    limit: Number(match[2]),
                  }),
                  detail ? detail : null,
                ]
                  .filter(Boolean)
                  .join(" — "),
              );
            } else {
              setStatus(t("agent.retrying"));
            }
          } else if (event.message.startsWith("image-progress:")) {
            // Live image-generation progress from the provider polling loop;
            // drives the placeholder box in the transcript, not the status
            // line, so the working indicator stays single.
            const pct = Number.parseInt(event.message.slice("image-progress:".length), 10);
            if (Number.isFinite(pct)) {
              setStatus(null);
              setImageProgress(Math.min(100, Math.max(0, pct)));
            }
          } else if (event.message.startsWith("mcp:")) {
            // `mcp:<server>: <error>` — surface a skipped server instead of
            // failing silently, so a broken npx/network setup is diagnosable.
            const message = event.message.slice(4);
            setStatus(message);
            append({
              id: nextMessageId("notice"),
              kind: "notice",
              text: message,
              time: timeNow(),
            });
          } else {
            // Provider retries and similar lifecycle notices belong in the
            // live status line, not as permanent transcript entries.
            setStatus(event.message);
          }
          break;
        }

        case "complete": {
          const replyTokens = turnTokens.current;
          finalizeTurn();
          toolMessageIds.current.clear();

          if (!turnText.current && event.text.trim()) {
            append({
              id: nextMessageId("assistant"),
              kind: "assistant",
              text: event.text,
              time: timeNow(),
              turn: turnRef.current,
              agent: agentNameRef.current || undefined,
              model: modelRef.current || undefined,
              tokens: replyTokens > 0 ? replyTokens : undefined,
            });
          }

          setUsage(event.usage);
          setStopReason(event.stopReason);
          // Every task done means the list has served its purpose; clear it
          // so a completed plan does not linger under the next conversation.
          if (
            tasksRef.current.length > 0 &&
            tasksRef.current.every((task) => task.status === "done")
          ) {
            updateTasks([]);
          }
          // A finished plan-mode turn produced the plan to approve.
          if (planModeRef.current) setPlanReady(true);
          setApprovals([]);
          setQuestion(null);
          // An injected message starts another run immediately; keep the stop
          // affordance available until that queued turn is over.
          if (queuedIds.current.length === 0) setBusy(false);
          break;
        }

        case "cancelled": {
          finalizeTurn();
          clearQueued();
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            textKey: "agent.stopped",
            time: timeNow(),
          });
          setApprovals([]);
          setQuestion(null);
          setBusy(false);
          // Stopping mid-plan is resumable: keep the prompt so Retry
          // continues from the current step instead of starting over.
          setFailedPrompt(basePromptRef.current ?? lastPrompt.current);
          break;
        }

        case "error": {
          finalizeTurn();
          clearQueued();
          logEvent("error", "agent", event.message);
          appendError(event.message);
          setApprovals([]);
          setQuestion(null);
          setBusy(false);
          setFailedPrompt(basePromptRef.current ?? lastPrompt.current);
          break;
        }

        case "profileProposal": {
          const profile = normalizeProfile(event.profile);
          if (!profile) break;
          const existing = event.existing
            ? normalizeProfile(event.existing)
            : null;
          setProposal({
            profile,
            existing,
            action: event.action,
            warnings: event.warnings,
          });
          append({
            id: nextMessageId("notice"),
            kind: "notice",
            text: t("agent.profileProposed", {
              name: profile.name || profileName || profile.id,
            }),
            time: timeNow(),
          });
          break;
        }

        case "injected": {
          turnText.current = false;
          const queued = queuedIds.current.shift();
          if (queued) {
            touch(queued, (message) =>
              message.kind === "user" ? { ...message, queued: false } : message,
            );
          }
          break;
        }

        case "injectDropped": {
          // The run ended before these follow-ups started. The runtime has
          // already discarded them, so mark them as unsent instead of leaving
          // rows that look delivered.
          clearQueued();
          break;
        }

        default:
          break;
      }
    },
    [
      append,
      appendError,
      clearQueued,
      enqueueApproval,
      ensureAssistant,
      ensureReasoning,
      finalizeTurn,
      flushDeltas,
      queueDelta,
      profileId,
      profileName,
      setApprovals,
      setBusy,
      stopReasoning,
      t,
      touch,
      updateTasks,
    ],
  );

  // Subscribe before the first start so early deltas are never lost.
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }

    let alive = true;
    let unlisten: UnlistenFn | undefined;

    void (async () => {
      const off = await onAgentEvent((envelope) => {
        if (!alive || envelope.sessionId !== sessionId) return;
        handleEvent(envelope.event);
      });

      if (!alive) {
        off();
        return;
      }
      unlisten = off;

      // Restore the busy state after a tab switch or webview reload.
      const status = await agentStatus(sessionId);
      if (!alive || !status) return;
      setProviderName(status.provider || providerRef.current.kind);
      setModelName(status.model || providerRef.current.model);
      if (status.running) setBusy(true);
      // The runtime owns plan mode; a reloaded webview starts with state reset.
      if (status.planMode) {
        planModeRef.current = true;
        setPlanMode(true);
      }
    })();

    return () => {
      alive = false;
      unlisten?.();
    };
  }, [handleEvent, sessionId, setBusy]);

  // Rehydrate from the on-disk JSONL transcript when this pane has no
  // in-memory snapshot (app restart, restored tab, reopened session). The
  // JSONL store is the source of truth on desktop, so an empty pane fetches
  // its history here instead of painting a blank transcript.
  useEffect(() => {
    if (!isNativeFs) return;
    if (readChatSnapshot(paneId)?.messages.length) return;
    const entry: SessionEntry = {
      id: sessionId,
      source: "native",
      title: "",
      provider: "",
      model: "",
      updatedAt: 0,
      messages: 0,
      size: 0,
      preview: "",
    };
    let cancelled = false;
    void loadResumeMessages(entry)
      .then((restored) => {
        if (cancelled || restored.length === 0) return;
        setMessages((current) =>
          current.length === 0 ? restored : [...restored, ...current],
        );
      })
      .catch(() => {
        /* no stored transcript yet: a brand-new session stays empty */
      });
    return () => {
      cancelled = true;
    };
  }, [paneId, sessionId]);

  // Keep the pane snapshot warm so switching tabs keeps the transcript.
  useEffect(() => {
    writeChatSnapshot(paneId, {
      messages,
      tasks,
      agentId: profileId ?? "architect",
      modelId: modelName || provider.model,
    });
  }, [paneId, messages, tasks, modelName, provider.model, profileId]);

  const runTurn = useCallback(
    async (text: string, attachments?: AgentAttachment[]) => {
      resetTurn();
      setStopReason(null);
      setFailedPrompt(null);
      setStatus(null);
      setPlanReady(false);
      setBusy(true);
      setApprovals([]);
      lastPrompt.current = text;
      lastAttachments.current = attachments ?? null;
      turnTokens.current = 0;

      try {
        const config = runtimeConfigFrom(settingsRef.current, languageRef.current);
        // Plan mode must be enforced by the runtime, not just by the banner:
        // `read-only` denies every write before the tool even runs.
        if (planModeRef.current) config.permissionPolicy = "read-only";
        const info = await startWhenIdle({
          sessionId,
          prompt: text,
          workspacePath: workspaceRef.current,
          provider: providerConfigFrom(providerRef.current),
          config,
          attachments,
        });
        setProviderName(info.provider || providerRef.current.kind);
        setModelName(info.model || providerRef.current.model);
      } catch (error) {
        setBusy(false);
        appendError(error);
        setFailedPrompt(basePromptRef.current ?? text);
      }
    },
    [appendError, resetTurn, sessionId, setApprovals, setBusy],
  );

  const send = useCallback(
    async (raw: string, attachments?: AgentAttachment[]) => {
      const text = raw.trim();
      if (!text) return;
      basePromptRef.current = text;

      const id = nextMessageId("user");
      append({
        id,
        kind: "user",
        text,
        attachments: attachments?.map((attachment) =>
          attachment.mime.startsWith("image/")
            ? {
                name: attachment.name,
                mime: attachment.mime,
                data: attachment.data,
              }
            : { name: attachment.name, mime: attachment.mime },
        ),
        queued: busyRef.current,
        time: timeNow(),
        at: Date.now(),
      });

      if (busyRef.current) {
        queuedIds.current.push(id);
        try {
          await agentInject(sessionId, text, attachments);
        } catch (error) {
          queuedIds.current = queuedIds.current.filter((queued) => queued !== id);
          const reason = errorText(error);
          // The turn ended between the busy check and the inject. Send the
          // message as a normal turn instead of leaving a row that never runs.
          if (reason.includes("session-idle") || reason.includes("unknown session")) {
            touch(id, (message) =>
              message.kind === "user" ? { ...message, queued: false } : message,
            );
            await runTurn(text, attachments);
            return;
          }
          touch(id, (message) =>
            message.kind === "user" ? { ...message, queued: false } : message,
          );
          appendError(error);
        }
        return;
      }

      await runTurn(text, attachments);
    },
    [append, appendError, resetTurn, runTurn, sessionId, touch],
  );

  /**
   * Drops the previous prompt from the live agent (or the stored transcript)
   * before re-sending it, so retry/regenerate never duplicate the message.
   */
  const rewind = useCallback(async () => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await agentRewind(sessionId);
        return;
      } catch (error) {
        // The runtime still considers the failed turn active for a few
        // milliseconds after the UI hears about it. Wait for it to clear;
        // rewinding anyway is not possible, and skipping it duplicates the
        // prompt in the model's history.
        if (attempt >= 12 || !errorText(error).includes("already running")) {
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 150));
      }
    }
  }, [sessionId]);

  const retry = useCallback(() => {
    if (busyRef.current || !failedPrompt) return;
    // Resume in place: keep the runtime history (original prompt + finished
    // tool results) and send a continuation pointer at the current step.
    // Rewinding here is what restarted the work from step one. Attachments
    // are already in the history, so they are not sent again.
    const original = basePromptRef.current ?? failedPrompt;
    const prompt = original.startsWith(RESUME_MARKER)
      ? original
      : buildResumePrompt(original, tasksRef.current);
    append({
      id: nextMessageId("notice"),
      kind: "notice",
      textKey: "agent.resumeRetry",
      time: timeNow(),
    });
    void runTurn(prompt);
  }, [append, failedPrompt, runTurn]);

  const stop = useCallback(() => {
    void agentCancel(sessionId).catch((error) => appendError(error));
  }, [appendError, sessionId]);

  /**
   * Re-runs the last prompt. Anything the previous answer streamed after the
   * user message is dropped first, so the transcript does not show two replies.
   */
  const regenerate = useCallback(() => {
    const prompt = lastPrompt.current;
    if (!prompt || busyRef.current) return;
    setMessages((current) => {
      let cut = current.length;
      while (cut > 0 && current[cut - 1].kind !== "user") cut -= 1;
      return cut > 0 ? current.slice(0, cut) : current;
    });
    void (async () => {
      await rewind();
      await runTurn(prompt, lastAttachments.current ?? undefined);
    })();
  }, [rewind, runTurn]);

  /** Toggles enforced plan mode from the composer button. */
  const togglePlanMode = useCallback(async () => {
    const next = !planModeRef.current;
    try {
      await agentSetPlanMode(sessionId, next);
      planModeRef.current = next;
      setPlanMode(next);
      setPlanReady(false);
    } catch (error) {
      appendError(error);
    }
  }, [appendError, sessionId]);

  /** Unlocks writes and asks the model to execute the plan it just wrote. */
  const approvePlan = useCallback(async () => {
    try {
      await agentSetPlanMode(sessionId, false);
    } catch (error) {
      appendError(error);
      return;
    }
    planModeRef.current = false;
    setPlanMode(false);
    setPlanReady(false);
    await send(t("plan.approvePrompt"));
  }, [appendError, send, sessionId, t]);

  const cancelPlan = useCallback(async () => {
    try {
      await agentSetPlanMode(sessionId, false);
    } catch (error) {
      appendError(error);
    }
    planModeRef.current = false;
    setPlanMode(false);
    setPlanReady(false);
  }, [appendError, sessionId]);

  const decide = useCallback(    async (decision: AgentPermissionDecision) => {
      const current = approvalRef.current;
      if (!current) return;

      resolveApproval(current.requestId ?? current.id);
      if (decision === "deny") {
        append({
          id: nextMessageId("tool"),
          kind: "tool",
          command: current.command,
          toolName: current.toolName,
          status: "denied",
          time: timeNow(),
        });
      }

      try {
        await agentRespondPermission(
          current.requestId ?? current.id,
          decision,
        );
      } catch (error) {
        appendError(error);
      }
    },
    [append, appendError, resolveApproval],
  );

  const answerQuestion = useCallback(
    async (answer: string) => {
      const current = question;
      if (!current) return;
      setQuestion(null);
      try {
        await agentRespondQuestion(current.requestId, answer.trim());
      } catch (error) {
        appendError(error);
      }
    },
    [appendError, question],
  );

  return {
    sessionId,
    messages,
    tasks,
    busy,
    status,
    imageProgress,
    approval,
    approvals,
    question,
    usage,
    providerName,
    modelName,
    stopReason,
    turn,
    context,
    compacting,
    subagents,
    hooks,
    /** True when the last turn failed and can be re-run as-is. */
    canRetry: failedPrompt !== null && !busy,
    send,
    stop,
    retry,
    regenerate,
    /** True while a turn can be regenerated (a prompt was already sent). */
    canRegenerate: lastPrompt.current !== null && !busy,
    allow: () => void decide("allow-once"),
    allowSession: () => void decide("allow-session"),
    deny: () => void decide("deny"),
    answerQuestion: (answer: string) => void answerQuestion(answer),
    proposal,
    dismissProposal: () => setProposal(null),
    planMode,
    planReady,
    togglePlanMode: () => void togglePlanMode(),
    approvePlan: () => void approvePlan(),
    cancelPlan: () => void cancelPlan(),
  };
}
