import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  isMemoryBackendKind,
  MEMORY_LAYER_IDS,
  type MemoryBackend,
  type MemoryLayerId,
} from "@/lib/memory";

export type PermissionPolicy = "ask" | "read-only" | "allow-all" | "deny-all";

/** Every tool cersei 0.2.6 ships (except the `vms` feature set). */
export type AgentToolId =
  | "read"
  | "write"
  | "edit"
  | "multiEdit"
  | "applyPatch"
  | "glob"
  | "grep"
  | "codeSearch"
  | "notebookEdit"
  | "bash"
  | "powershell"
  | "webFetch"
  | "enterPlanMode"
  | "exitPlanMode"
  | "todoWrite"
  | "cronCreate"
  | "cronList"
  | "cronDelete"
  | "sleep"
  | "remoteTrigger"
  | "sendMessage"
  | "taskCreate"
  | "taskGet"
  | "taskUpdate"
  | "taskList"
  | "taskStop"
  | "taskOutput"
  | "enterWorktree"
  | "exitWorktree"
  | "askUser"
  | "syntheticOutput"
  | "config"
  | "lsp"
  | "toolSearch"
  | "skill"
  /** App-specific: propose an agent profile for the user to approve. */
  | "proposeProfile"
  /** App-specific: add, list, remove, and test MCP servers. */
  | "mcpAuthor"
  /** Wildcard: every tool the app can run. Only the managed main agent uses it. */
  | "*";

export type AgentToolGroup = {
  /** Group id, also used for the `agent.toolGroup.<id>` label. */
  id: string;
  tools: Exclude<AgentToolId, "*">[];
};

/**
 * Mirrors the categories cersei assigns to its built-in tools, so the settings
 * dialog reads like the library's tool table.
 */
export const AGENT_TOOL_GROUPS: AgentToolGroup[] = [
  {
    id: "files",
    tools: [
      "read",
      "write",
      "edit",
      "multiEdit",
      "applyPatch",
      "glob",
      "grep",
      "codeSearch",
      "notebookEdit",
    ],
  },
  { id: "shell", tools: ["bash", "powershell"] },
  { id: "web", tools: ["webFetch"] },
  { id: "planning", tools: ["enterPlanMode", "exitPlanMode", "todoWrite"] },
  { id: "schedule", tools: ["cronCreate", "cronList", "cronDelete", "sleep", "remoteTrigger"] },
  {
    id: "orchestration",
    tools: [
      "sendMessage",
      "taskCreate",
      "taskGet",
      "taskUpdate",
      "taskList",
      "taskStop",
      "taskOutput",
    ],
  },
  { id: "worktree", tools: ["enterWorktree", "exitWorktree"] },
  {
    id: "meta",
    tools: [
      "skill",
      "lsp",
      "toolSearch",
      "askUser",
      "syntheticOutput",
      "config",
      "proposeProfile",
      "mcpAuthor",
    ],
  },
];

export const AGENT_TOOL_IDS: AgentToolId[] = AGENT_TOOL_GROUPS.flatMap(
  (group) => group.tools,
);

export const AGENT_TOOL_COUNT = AGENT_TOOL_IDS.length;

/**
 * Tools cersei ships without a working backend here. They stay in the picker so
 * a specialised agent can select them, but the general agent's wildcard skips
 * them. Mirrors `UNAVAILABLE_TOOL_IDS` in `src-tauri/src/agents.rs`.
 */
export const UNAVAILABLE_TOOL_IDS: AgentToolId[] = [
  "enterWorktree",
  "exitWorktree",
  "cronCreate",
  "cronList",
  "cronDelete",
  "remoteTrigger",
  "config",
  "sendMessage",
  "taskCreate",
  "taskGet",
  "taskUpdate",
  "taskList",
  "taskStop",
  "taskOutput",
  "proposeProfile",
];

/** Every tool the app can actually run, in picker order. */
export function workingToolIds(): AgentToolId[] {
  return AGENT_TOOL_IDS.filter((id) => !UNAVAILABLE_TOOL_IDS.includes(id));
}

export function isAgentToolId(value: unknown): value is AgentToolId {
  if (value === "*") return true;
  return typeof value === "string" && AGENT_TOOL_IDS.includes(value as AgentToolId);
}

/**
 * How an agent scopes skills and MCP servers.
 *
 * `"all"` follows the user's global enabled list. `"selected"` uses exactly the
 * agent's own list, so an empty list means "none" rather than "everything".
 * Profiles written before scopes existed load as `"all"`.
 */
export type AgentScope = "all" | "selected";

export function isAgentScope(value: unknown): value is AgentScope {
  return value === "all" || value === "selected";
}

/**
 * How the profile prompt combines with the app's fixed operating contract.
 *
 * `merge` puts the role prompt first (so it owns the agent's identity) and
 * follows it with the shared contract. `append` keeps the legacy order: the
 * shared Qirtas identity first, then the role text. `replace` drops the shared
 * contract and sends only the role prompt.
 */
export type AgentPromptMode = "merge" | "append" | "replace";

export function isAgentPromptMode(value: unknown): value is AgentPromptMode {
  return value === "merge" || value === "append" || value === "replace";
}

export function agentToolLabelKey(id: Exclude<AgentToolId, "*">) {
  return `agent.tool.${id}` as const;
}

/**
 * Thinking depth shown to the user as a named level instead of a raw token
 * budget. The budget stays the wire value for budget-style providers
 * (Anthropic/Gemini); effort-style providers receive the level name itself,
 * so the same setting means the same thing everywhere.
 */
export type ThinkingLevel = "off" | "low" | "medium" | "high" | "max";

export const THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "low",
  "medium",
  "high",
  "max",
];

export const THINKING_LEVEL_BUDGETS: Record<ThinkingLevel, number> = {
  off: 0,
  low: 1024,
  medium: 4096,
  high: 8192,
  max: 32768,
};

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return (
    value === "off" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "max"
  );
}

/** Maps a legacy numeric budget onto the closest named level. */
export function thinkingLevelFromBudget(budget: number): ThinkingLevel {
  if (!budget || budget < 1024) return "off";
  if (budget <= 2048) return "low";
  if (budget <= 6144) return "medium";
  if (budget <= 16384) return "high";
  return "max";
}

/** Budget for a level, kept below `maxTokens` so strict providers accept it. */
export function thinkingBudgetForLevel(
  level: ThinkingLevel,
  maxTokens?: number,
): number {
  const budget = THINKING_LEVEL_BUDGETS[level];
  if (budget === 0) return 0;
  if (!maxTokens) return budget;
  const ceiling = Math.max(0, Math.min(64_000, maxTokens - 1024));
  return ceiling < 1024 ? 0 : Math.min(budget, ceiling);
}

export type AgentSettings = {
  tools: AgentToolId[];
  permissionPolicy: PermissionPolicy;
  maxTurns: number;
  maxTokens: number;
  temperature: number;
  /** Named thinking depth; the source of truth for the UI. */
  thinkingLevel: ThinkingLevel;
  /** Derived token budget for budget-style providers (legacy field). */
  thinkingBudget: number;
  autoCompact: boolean;
  compactThreshold: number;
  systemPrompt: string;
  /** How the prompt combines with the fixed base contract. */
  promptMode: AgentPromptMode;
  /** Servers this agent may call, when `mcpMode` is `"selected"`. */
  mcpServers: string[];
  /** Skills this agent may load, when `skillsMode` is `"selected"`. */
  skills: string[];
  mcpMode: AgentScope;
  skillsMode: AgentScope;
  /** Memory backend this agent uses (`off`, `full`, `graph`, `flat`, `custom`). */
  memoryBackend?: MemoryBackend;
  /** Standing-instruction layers this agent reads; missing means the global set. */
  memoryLayers?: MemoryLayerId[];
};

/** Enough for a normal coding session; the other tools stay one click away. */
const DEFAULT_TOOLS: AgentToolId[] = [
  "read",
  "write",
  "edit",
  "multiEdit",
  "applyPatch",
  "glob",
  "grep",
  "codeSearch",
  "notebookEdit",
  "bash",
  "powershell",
  "webFetch",
  "todoWrite",
  "askUser",
  "skill",
];

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  tools: DEFAULT_TOOLS,
  permissionPolicy: "ask",
  maxTurns: 0,
  maxTokens: 16_000,
  temperature: 0.2,
  thinkingLevel: "off",
  thinkingBudget: 0,
  autoCompact: true,
  compactThreshold: 0.8,
  systemPrompt: "",
  promptMode: "merge",
  mcpServers: [],
  skills: [],
  // A blank agent must not silently inherit every server and skill.
  mcpMode: "selected",
  skillsMode: "selected",
};

const STORAGE_KEY = "cersei-agent-settings";

/** Group ids persisted by earlier builds, expanded to the individual tools. */
const LEGACY_TOOLS: Record<string, AgentToolId[]> = {
  shell: ["bash", "powershell"],
  web: ["webFetch"],
  todo: ["todoWrite"],
  subagents: [
    "sendMessage",
    "taskCreate",
    "taskGet",
    "taskUpdate",
    "taskList",
    "taskStop",
    "taskOutput",
  ],
  memory: [],
};

function migrateTools(value: unknown): AgentToolId[] {
  if (!Array.isArray(value)) return DEFAULT_TOOLS;
  const tools: AgentToolId[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const candidates = LEGACY_TOOLS[entry] ?? [entry];
    for (const candidate of candidates) {
      if (isAgentToolId(candidate) && !tools.includes(candidate)) {
        tools.push(candidate);
      }
    }
  }
  return tools;
}

function load(): AgentSettings {
  if (typeof window === "undefined") return DEFAULT_AGENT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_AGENT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AgentSettings> | null;
    if (!parsed || typeof parsed !== "object") return DEFAULT_AGENT_SETTINGS;

    return {
      tools: migrateTools(parsed.tools),
      permissionPolicy:
        parsed.permissionPolicy === "read-only" ||
        parsed.permissionPolicy === "allow-all" ||
        parsed.permissionPolicy === "deny-all"
          ? parsed.permissionPolicy
          : "ask",
      maxTurns: clampNumber(parsed.maxTurns, 0, 500, DEFAULT_AGENT_SETTINGS.maxTurns),
      maxTokens: clampNumber(
        parsed.maxTokens,
        1_000,
        500_000,
        DEFAULT_AGENT_SETTINGS.maxTokens,
      ),
      temperature: clampNumber(parsed.temperature, 0, 2, DEFAULT_AGENT_SETTINGS.temperature),
      thinkingLevel: isThinkingLevel(parsed.thinkingLevel)
        ? parsed.thinkingLevel
        : thinkingLevelFromBudget(
            clampNumber(
              parsed.thinkingBudget,
              0,
              64_000,
              DEFAULT_AGENT_SETTINGS.thinkingBudget,
            ),
          ),
      thinkingBudget: isThinkingLevel(parsed.thinkingLevel)
        ? thinkingBudgetForLevel(
            parsed.thinkingLevel,
            clampNumber(
              parsed.maxTokens,
              1_000,
              500_000,
              DEFAULT_AGENT_SETTINGS.maxTokens,
            ),
          )
        : clampNumber(
            parsed.thinkingBudget,
            0,
            64_000,
            DEFAULT_AGENT_SETTINGS.thinkingBudget,
          ),
      autoCompact: parsed.autoCompact !== false,
      compactThreshold: clampNumber(
        parsed.compactThreshold,
        0.4,
        0.98,
        DEFAULT_AGENT_SETTINGS.compactThreshold,
      ),
      systemPrompt:
        typeof parsed.systemPrompt === "string"
          ? parsed.systemPrompt
          : DEFAULT_AGENT_SETTINGS.systemPrompt,
      promptMode: isAgentPromptMode(parsed.promptMode)
        ? parsed.promptMode
        : DEFAULT_AGENT_SETTINGS.promptMode,
      mcpServers: stringList(parsed.mcpServers),
      skills: stringList(parsed.skills),
      // Legacy settings had no modes; empty lists meant "everything".
      mcpMode: isAgentScope(parsed.mcpMode) ? parsed.mcpMode : "all",
      skillsMode: isAgentScope(parsed.skillsMode) ? parsed.skillsMode : "all",
      // Missing means "use the global memory preference".
      memoryBackend: memoryBackendIn(parsed.memoryBackend),
      memoryLayers: Array.isArray(parsed.memoryLayers)
        ? MEMORY_LAYER_IDS.filter((layer) =>
            parsed.memoryLayers?.includes(layer),
          )
        : undefined,
    };
  } catch {
    return DEFAULT_AGENT_SETTINGS;
  }
}

function memoryBackendIn(value: unknown): MemoryBackend | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Partial<MemoryBackend>;
  if (!isMemoryBackendKind(record.kind)) return undefined;
  const path = typeof record.path === "string" ? record.path.trim() : "";
  return { kind: record.kind, path };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

/* ------------------------------------------------------------------ */
/* Shared store                                                        */
/* ------------------------------------------------------------------ */

/**
 * One module-level store: the chat pane and the settings dialog must agree on
 * the tool list, otherwise a tool change would only apply to the next restart.
 */
let settingsState: AgentSettings = load();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function commit(next: AgentSettings) {
  settingsState = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  for (const listener of listeners) listener();
}

export function useAgentSettings() {
  const settings = useSyncExternalStore(
    subscribe,
    () => settingsState,
    () => settingsState,
  );

  const update = useCallback((patch: Partial<AgentSettings>) => {
    const next = { ...settingsState, ...patch };
    // Keep the legacy budget field in step with the named level so every
    // consumer (runtime, profiles, old sessions) agrees on the depth.
    if (patch.thinkingLevel) {
      next.thinkingBudget = thinkingBudgetForLevel(
        patch.thinkingLevel,
        next.maxTokens,
      );
    } else if (patch.maxTokens !== undefined) {
      next.thinkingBudget = thinkingBudgetForLevel(
        next.thinkingLevel,
        next.maxTokens,
      );
    }
    commit(next);
  }, []);

  const toggleTool = useCallback((tool: AgentToolId) => {
    const tools = settingsState.tools.includes(tool)
      ? settingsState.tools.filter((entry) => entry !== tool)
      : [...settingsState.tools, tool];
    commit({ ...settingsState, tools });
  }, []);

  /** Enables or disables a whole category in one click. */
  const toggleGroup = useCallback((group: AgentToolGroup) => {
    const active = group.tools.every((tool) => settingsState.tools.includes(tool));
    const rest = settingsState.tools.filter(
      (tool) => !group.tools.some((entry) => entry === (tool as string)),
    );
    commit({
      ...settingsState,
      tools: active ? rest : [...rest, ...group.tools],
    });
  }, []);

  const reset = useCallback(() => {
    commit(DEFAULT_AGENT_SETTINGS);
  }, []);

  return useMemo(
    () => ({ settings, update, toggleTool, toggleGroup, reset }),
    [settings, update, toggleTool, toggleGroup, reset],
  );
}
