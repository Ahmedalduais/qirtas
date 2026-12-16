import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  thinkingBudgetForLevel,
  type AgentSettings,
  type ThinkingLevel,
} from "@/lib/agent-settings";
import { skillPreferences, mcpPreferences, type McpServerInput } from "@/lib/mcp";
import { readMemoryPreferences, type MemoryBackend } from "@/lib/memory";
import { normalizeModelId, type Provider } from "@/lib/providers";

/* ------------------------------------------------------------------ */
/* Contract                                                            */
/* ------------------------------------------------------------------ */

export const AGENT_EVENT = "agent://event";

export type AgentUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd?: number | null;
};

export type AgentStopReason =
  | "end_turn"
  | "max_tokens"
  | "tool_use"
  | "stop_sequence"
  | "content_filter";

export type AgentPermissionLevel =
  | "none"
  | "read-only"
  | "write"
  | "execute"
  | "dangerous"
  | "forbidden";

export type AgentPermissionDecision =
  | "allow"
  | "allow-once"
  | "allow-session"
  | "deny";

export type AgentQuestionItem = {
  question: string;
  header?: string;
  options: string[];
};

export type AgentEvent =
  | { type: "sessionStarted"; provider: string; model: string }
  | { type: "textDelta"; delta: string }
  | { type: "thinkingDelta"; delta: string }
  | { type: "toolStart"; id: string; name: string; input: unknown }
  | {
      /** Emitted before the permission policy runs, so the card can say
       *  "waiting for approval" while `permissionRequired` is pending. */
      type: "toolPermission";
      id: string;
      name: string;
      level: AgentPermissionLevel;
    }
  | {
      type: "toolEnd";
      id: string;
      name: string;
      result: string;
      isError: boolean;
      durationMs: number;
      /** Tool-result metadata: skill name/format, read ranges, MCP info, … */
      metadata?: Record<string, unknown> | null;
      /** RTK compression metrics, when the runtime compressed the output. */
      compression?: {
        beforeBytes: number;
        afterBytes: number;
        beforeLines: number;
        afterLines: number;
        savingsPct: number;
      } | null;
    }
  | {
      type: "permissionRequired";
      requestId: string;
      toolName: string;
      toolInput: unknown;
      description: string;
      level: AgentPermissionLevel;
    }
  | {
      type: "questionAsked";
      requestId: string;
      questions: AgentQuestionItem[];
    }
  | { type: "turnStart"; turn: number }
  | {
      type: "turnComplete";
      turn: number;
      stopReason: AgentStopReason;
      usage: AgentUsage;
    }
  | { type: "modelRequest"; turn: number; messageCount: number; tokenEstimate: number }
  | { type: "modelResponse"; turn: number; model: string }
  | { type: "tokenWarning"; pctUsed: number; state: "normal" | "warning" | "critical" }
  | {
      type: "compactStart";
      reason: "threshold" | "manual" | "overflow";
      messagesBefore: number;
    }
  | { type: "compactEnd"; messagesAfter: number; tokensFreed: number }
  | {
      type: "costUpdate";
      turnCost: number;
      cumulativeCost: number;
      inputTokens: number;
      outputTokens: number;
    }
  | { type: "status"; message: string }
  | { type: "error"; message: string }
  | { type: "cancelled" }
  | {
      type: "complete";
      text: string;
      turns: number;
      stopReason: AgentStopReason;
      usage: AgentUsage;
      toolCalls: number;
    }
  | { type: "sessionLoaded"; id: string; messageCount: number }
  | { type: "sessionSaved"; id: string }
  | { type: "subAgentSpawned"; agentId: string; prompt: string }
  | { type: "subAgentComplete"; agentId: string; text: string; turns: number }
  | { type: "hookFired"; event: string; hook: string }
  | { type: "hookBlocked"; event: string; hook: string; reason: string }
  | { type: "injected"; message: string; queued: boolean }
  | { type: "injectDropped"; count: number }
  | {
      type: "profileProposal";
      profile: unknown;
      existing: unknown | null;
      action: "create" | "update" | "builtin";
      warnings: string[];
    };

export type AgentEventEnvelope = {
  sessionId: string;
  seq: number;
  event: AgentEvent;
};

export type AgentProviderKind =
  | "google"
  | "grok"
  | "openkilo"
  | "ollama"
  | "custom";

export type AgentProviderConfig = {
  kind: AgentProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Custom headers sent with every model request (gateway tokens, …). */
  headers?: { name: string; value: string }[];
};

export type AgentPermissionPolicy =
  | "ask"
  | "read-only"
  | "allow-all"
  | "deny-all";

export type AgentRuntimeConfig = {
  tools: string[];
  permissionPolicy: AgentPermissionPolicy;
  maxTurns: number;
  maxTokens: number;
  temperature?: number;
  /** Named thinking depth sent to effort-style providers. */
  thinkingLevel?: ThinkingLevel;
  thinkingBudget?: number;
  autoCompact: boolean;
  compactThreshold: number;
  systemPrompt?: string;
  /** How the prompt combines with the fixed base contract. */
  promptMode?: "merge" | "append" | "replace";
  language?: "en" | "ar";
  /** Extra skill folders from Settings → MCP & skills. */
  skillRoots?: string[];
  /** Skill names turned off in Settings. */
  disabledSkills?: string[];
  /** Skills this agent may load, when `skillsMode` is `"selected"`. */
  allowedSkills?: string[];
  /** `"all"` (every enabled skill) or `"selected"` (exactly `allowedSkills`). */
  skillsMode?: "all" | "selected";
  /** Enabled MCP servers; their tools join the agent at start. */
  mcpServers?: McpServerInput[];
  /** Server names this agent may call, when `mcpMode` is `"selected"`. */
  allowedMcpServers?: string[];
  /** `"all"` (every enabled server) or `"selected"` (exactly the list). */
  mcpMode?: "all" | "selected";
  /** Standing-instruction layers the prompt should read (CLAUDE.md hierarchy). */
  memoryLayers?: string[];
  /** Memory backend and its storage path. */
  memoryBackend?: MemoryBackend;
};

/** One file the user attached in the composer, ready for the model. */
export type AgentAttachment = {
  name: string;
  /** MIME type; decides whether the runtime sends an image block or text. */
  mime: string;
  /** Base64-encoded bytes (no `data:` prefix). */
  data: string;
};

export type AgentStartRequest = {
  sessionId?: string;
  prompt: string;
  workspacePath?: string;
  provider: AgentProviderConfig;
  config: AgentRuntimeConfig;
  /** Images/documents go to the provider as content blocks. */
  attachments?: AgentAttachment[];
};

export type AgentSessionInfo = {
  sessionId: string;
  provider: string;
  model: string;
  /** True when an existing idle conversation was continued. */
  reused: boolean;
};

export type AgentSessionStatus = {
  sessionId: string;
  provider: string;
  model: string;
  running: boolean;
  /** Enforced plan mode, owned by the runtime so it survives a reload. */
  planMode?: boolean;
};

/* ------------------------------------------------------------------ */
/* Bridge                                                              */
/* ------------------------------------------------------------------ */

export const isAgentAvailable =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function agentStart(
  request: AgentStartRequest,
): Promise<AgentSessionInfo> {
  if (!isAgentAvailable) throw new Error("agent bridge requires the desktop app");
  return invoke<AgentSessionInfo>("agent_start", { request });
}

export async function agentCancel(sessionId: string): Promise<void> {
  if (!isAgentAvailable) return;
  await invoke("agent_cancel", { sessionId });
}

export async function agentInject(
  sessionId: string,
  message: string,
  attachments?: AgentAttachment[],
): Promise<void> {
  if (!isAgentAvailable) throw new Error("agent bridge requires the desktop app");
  await invoke("agent_inject", { sessionId, message, attachments });
}

/**
 * Drops the last prompt and its answer from the live agent.
 *
 * Called before retrying or regenerating so the model does not see the same
 * prompt twice. Returns how many messages were removed.
 */
export async function agentRewind(sessionId: string): Promise<number> {
  if (!isAgentAvailable) return 0;
  return invoke<number>("agent_rewind", { sessionId });
}

export async function agentRespondPermission(
  requestId: string,
  decision: AgentPermissionDecision,
  reason?: string,
): Promise<void> {
  if (!isAgentAvailable) throw new Error("agent bridge requires the desktop app");
  await invoke("agent_respond_permission", { requestId, decision, reason });
}

/** Answers a pending `AskUserQuestion`; an empty answer means "skip". */
export async function agentRespondQuestion(
  requestId: string,
  answer: string,
): Promise<void> {
  if (!isAgentAvailable) throw new Error("agent bridge requires the desktop app");
  await invoke("agent_respond_question", { requestId, answer });
}

/** Ends the Rust-side session and releases its conversation history. */
export async function agentClose(sessionId: string): Promise<void> {
  if (!isAgentAvailable) return;
  await invoke("agent_close", { sessionId });
}

/** Enables or disables enforced plan mode for a session. */
export async function agentSetPlanMode(
  sessionId: string,
  enabled: boolean,
): Promise<void> {
  if (!isAgentAvailable) return;
  await invoke("agent_set_plan_mode", { sessionId, enabled });
}

/** Reports whether a turn is still running; used when a pane remounts. */export async function agentStatus(
  sessionId: string,
): Promise<AgentSessionStatus | null> {
  if (!isAgentAvailable) return null;
  return invoke<AgentSessionStatus | null>("agent_status", { sessionId });
}

export function onAgentEvent(
  handler: (envelope: AgentEventEnvelope) => void,
): Promise<UnlistenFn> {
  return listen<AgentEventEnvelope>(AGENT_EVENT, (event) => handler(event.payload));
}

/* ------------------------------------------------------------------ */
/* Request helpers                                                     */
/* ------------------------------------------------------------------ */

export function providerConfigFrom(provider: Provider): AgentProviderConfig {
  return {
    kind: provider.kind,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: normalizeModelId(provider),
    headers: provider.headers
      .map((header) => ({
        name: header.name.trim(),
        value: header.value,
      }))
      .filter((header) => header.name.length > 0),
  };
}

export function runtimeConfigFrom(
  settings: AgentSettings,
  language?: "en" | "ar",
  skills: { roots: string[]; disabled: string[] } = skillPreferences(),
): AgentRuntimeConfig {
  const allowedServers = settings.mcpServers ?? [];
  const servers = mcpPreferences();
  const memory = readMemoryPreferences();
  return {
    tools: settings.tools,
    permissionPolicy: settings.permissionPolicy,
    maxTurns: settings.maxTurns,
    maxTokens: settings.maxTokens,
    temperature: settings.temperature,
    thinkingLevel: settings.thinkingLevel,
    thinkingBudget: thinkingBudgetForLevel(
      settings.thinkingLevel,
      settings.maxTokens,
    ),
    autoCompact: settings.autoCompact,
    compactThreshold: settings.compactThreshold,
    systemPrompt: settings.systemPrompt,
    promptMode: settings.promptMode,
    language,
    skillRoots: skills.roots,
    disabledSkills: skills.disabled,
    allowedSkills: settings.skills ?? [],
    skillsMode: settings.skillsMode ?? "all",
    mcpServers: servers,
    allowedMcpServers: allowedServers,
    mcpMode: settings.mcpMode ?? "all",
    memoryLayers: settings.memoryLayers ?? memory.layers,
    memoryBackend: settings.memoryBackend ?? memory.backend,
  };
}
