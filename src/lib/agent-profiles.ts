import {
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_AGENT_SETTINGS,
  isAgentPromptMode,
  isAgentScope,
  isAgentToolId,
  isThinkingLevel,
  thinkingBudgetForLevel,
  thinkingLevelFromBudget,
  workingToolIds,
  type AgentPromptMode,
  type AgentScope,
  type AgentSettings,
  type AgentToolId,
  type PermissionPolicy,
  type ThinkingLevel,
} from "@/lib/agent-settings";
import {
  DEFAULT_MEMORY_BACKEND,
  isMemoryBackendKind,
  MEMORY_LAYER_IDS,
  type MemoryBackend,
  type MemoryLayerId,
} from "@/lib/memory";

/**
 * Agent profiles are JSON in `<app-data>/agents/*.json` in the desktop app. The
 * browser preview keeps user profiles in localStorage and ships the built-in
 * copies so the UI stays usable without Tauri.
 */
export type AgentProfile = {
  schemaVersion: number;
  id: string;
  name: string;
  description: string;
  short: string;
  builtin: boolean;
  /** The app owns this profile; the settings dialog hides its edit form. */
  managed: boolean;
  systemPrompt: string;
  /** How the prompt combines with the fixed base contract. */
  promptMode: AgentPromptMode;
  /** Concrete tool ids, or `["*"]` for every tool the app supports. */
  tools: AgentToolId[];
  permissionPolicy: PermissionPolicy;
  maxTurns: number;
  maxTokens: number;
  temperature: number;
  /** Named thinking depth (`off`/`low`/`medium`/`high`/`max`). */
  thinkingLevel: ThinkingLevel;
  /** Derived token budget kept for older runtimes and stored files. */
  thinkingBudget: number;
  autoCompact: boolean;
  compactThreshold: number;
  /** Servers this agent may call, when `mcpMode` is `"selected"`. */
  mcpServers: string[];
  /** Skills this agent may load, when `skillsMode` is `"selected"`. */
  skills: string[];
  mcpMode: AgentScope;
  skillsMode: AgentScope;
  /** Memory backend this agent uses (`off`, `full`, `graph`, `flat`, `custom`). */
  memoryBackend: MemoryBackend;
  /** Standing-instruction layers this agent reads (empty = none). */
  memoryLayers: MemoryLayerId[];
  /** Provider kind this agent uses; empty means the global default. */
  provider: string;
  /** Model id this agent uses; empty means the provider's default. */
  model: string;
  createdAt?: number | null;
  updatedAt?: number | null;
};

export type ProfileProposal = {
  profile: AgentProfile;
  existing: AgentProfile | null;
  action: "create" | "update" | "builtin";
  warnings: string[];
};

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const PREVIEW_KEY = "cersei-agent-profiles";
const PREVIEW_GENERAL_ID = "general";
const PREVIEW_ARCHITECT_ID = "architect";
/** Provider kinds a profile may pin; anything else falls back to the default. */
const PROVIDER_KINDS = new Set(["google", "grok", "openkilo", "ollama", "custom"]);

const PREVIEW_GENERAL: AgentProfile = {
  schemaVersion: 1,
  id: PREVIEW_GENERAL_ID,
  name: "Qirtas General",
  description:
    "General-purpose coding and research agent for the workspace.",
  short: "CG",
  builtin: true,
  managed: true,
  systemPrompt:
    "You are the default agent for everyday work in this workspace. Read before editing, make the smallest correct change, verify it, and report what changed.",
  promptMode: "merge",
  tools: ["*"],
  permissionPolicy: "ask",
  // 0 = no fixed turn cap, matching the managed general profile.
  maxTurns: 0,
  maxTokens: 8_192,
  temperature: 0.2,
  // Always on at `medium`: Gemini's default depth for 3.8-flash, and below
  // `maxTokens`, which Anthropic requires.
  thinkingLevel: "medium",
  thinkingBudget: 4096,
  autoCompact: true,
  compactThreshold: 0.8,
  mcpServers: [],
  skills: [],
  mcpMode: "all",
  skillsMode: "all",
  memoryBackend: { ...DEFAULT_MEMORY_BACKEND },
  memoryLayers: [...MEMORY_LAYER_IDS],
  provider: "",
  model: "",
  createdAt: null,
  updatedAt: null,
};

const PREVIEW_ARCHITECT: AgentProfile = {
  schemaVersion: 1,
  id: PREVIEW_ARCHITECT_ID,
  name: "Qirtas Architect",
  description:
    "Designs agents, skills, and MCP servers, then asks for approval.",
  short: "AR",
  builtin: true,
  managed: false,
  systemPrompt:
    "You are Qirtas Architect. Design agents, skills, and MCP servers. Ask before risky changes and explain trade-offs.",
  promptMode: "merge",
  tools: [
    "read",
    "write",
    "edit",
    "multiEdit",
    "glob",
    "grep",
    "webFetch",
    "todoWrite",
    "askUser",
    "skill",
    "proposeProfile",
    "mcpAuthor",
  ],
  permissionPolicy: "ask",
  maxTurns: 40,
  maxTokens: 12_000,
  temperature: 0.2,
  thinkingLevel: "off",
  thinkingBudget: 0,
  autoCompact: true,
  compactThreshold: 0.8,
  mcpServers: [],
  skills: [],
  mcpMode: "all",
  skillsMode: "all",
  memoryBackend: { ...DEFAULT_MEMORY_BACKEND },
  memoryLayers: [...MEMORY_LAYER_IDS],
  provider: "",
  model: "",
  createdAt: null,
  updatedAt: null,
};

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

type ProfileState = {
  profiles: AgentProfile[];
  loading: boolean;
  error: string | null;
};

let state: ProfileState = {
  profiles: isTauri ? [] : [PREVIEW_GENERAL, PREVIEW_ARCHITECT],
  loading: false,
  error: null,
};
let loadPromise: Promise<void> | null = null;

const listeners = new Set<() => void>();

function commit(next: ProfileState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function previewProfiles(): AgentProfile[] {
  if (typeof window === "undefined") {
    return [PREVIEW_GENERAL, PREVIEW_ARCHITECT];
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const stored = Array.isArray(parsed)
      ? parsed
          .map(normalizeProfile)
          .filter((entry): entry is AgentProfile => entry !== null)
          .filter(
            (entry) =>
              !entry.builtin &&
              entry.id !== PREVIEW_GENERAL_ID &&
              entry.id !== PREVIEW_ARCHITECT_ID,
          )
      : [];
    return [PREVIEW_GENERAL, PREVIEW_ARCHITECT, ...stored];
  } catch {
    return [PREVIEW_GENERAL, PREVIEW_ARCHITECT];
  }
}

export function normalizeProfile(value: unknown): AgentProfile | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.name !== "string") {
    return null;
  }

  const tools = Array.isArray(record.tools)
    ? record.tools.filter(isAgentToolId)
    : DEFAULT_AGENT_SETTINGS.tools.slice(0, 8);

  const policy =
    record.permissionPolicy === "read-only" ||
    record.permissionPolicy === "allow-all" ||
    record.permissionPolicy === "deny-all"
      ? record.permissionPolicy
      : "ask";

  return {
    schemaVersion: 1,
    id: record.id,
    name: record.name,
    description:
      typeof record.description === "string" ? record.description : "",
    short: typeof record.short === "string" ? record.short : "",
    builtin: record.builtin === true,
    managed: record.managed === true,
    systemPrompt:
      typeof record.systemPrompt === "string" ? record.systemPrompt : "",
    promptMode: isAgentPromptMode(record.promptMode)
      ? record.promptMode
      : "merge",
    tools: tools.length > 0 ? tools : ["read"],
    permissionPolicy: policy,
    maxTurns: numberIn(record.maxTurns, 0, 500, 40),
    maxTokens: numberIn(record.maxTokens, 256, 500_000, 12_000),
    temperature: numberIn(record.temperature, 0, 2, 0.2),
    thinkingLevel: isThinkingLevel(record.thinkingLevel)
      ? record.thinkingLevel
      : thinkingLevelFromBudget(
          numberIn(record.thinkingBudget, 0, 64_000, 0),
        ),
    thinkingBudget: isThinkingLevel(record.thinkingLevel)
      ? thinkingBudgetForLevel(
          record.thinkingLevel,
          numberIn(record.maxTokens, 256, 500_000, 12_000),
        )
      : numberIn(record.thinkingBudget, 0, 64_000, 0),
    autoCompact: record.autoCompact !== false,
    compactThreshold: numberIn(record.compactThreshold, 0.4, 0.98, 0.8),
    mcpServers: Array.isArray(record.mcpServers)
      ? record.mcpServers.filter(
          (entry): entry is string => typeof entry === "string",
        )
      : [],
    skills: Array.isArray(record.skills)
      ? record.skills.filter((entry): entry is string => typeof entry === "string")
      : [],
    // Profiles written before scopes existed used empty lists to mean "all".
    mcpMode: isAgentScope(record.mcpMode) ? record.mcpMode : "all",
    skillsMode: isAgentScope(record.skillsMode) ? record.skillsMode : "all",
    memoryBackend: memoryBackendIn(record.memoryBackend),
    memoryLayers: Array.isArray(record.memoryLayers)
      ? MEMORY_LAYER_IDS.filter((layer) =>
          (record.memoryLayers as unknown[]).includes(layer),
        )
      : [...MEMORY_LAYER_IDS],
    provider:
      typeof record.provider === "string" &&
      PROVIDER_KINDS.has(record.provider)
        ? record.provider
        : "",
    model: typeof record.model === "string" ? record.model.trim() : "",
    createdAt: typeof record.createdAt === "number" ? record.createdAt : null,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : null,
  };
}

function memoryBackendIn(value: unknown): MemoryBackend {
  const record = (value ?? {}) as Partial<MemoryBackend>;
  const kind = isMemoryBackendKind(record.kind)
    ? record.kind
    : DEFAULT_MEMORY_BACKEND.kind;
  const path = typeof record.path === "string" ? record.path.trim() : "";
  const usesGraph = kind === "full" || kind === "graph";
  return {
    kind,
    path: usesGraph ? path || DEFAULT_MEMORY_BACKEND.path : path,
  };
}

function numberIn(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function sortProfiles(profiles: AgentProfile[]) {
  return [...profiles].sort((left, right) => {
    if (left.builtin !== right.builtin) return left.builtin ? -1 : 1;
    // General is the default agent, so it leads the list instead of sorting
    // alphabetically behind Architect.
    if (left.builtin && right.builtin) {
      const leftGeneral = left.id === PREVIEW_GENERAL_ID ? 0 : 1;
      const rightGeneral = right.id === PREVIEW_GENERAL_ID ? 0 : 1;
      if (leftGeneral !== rightGeneral) return leftGeneral - rightGeneral;
    }
    return left.name.localeCompare(right.name);
  });
}

function writePreview(profiles: AgentProfile[]) {
  try {
    window.localStorage.setItem(
      PREVIEW_KEY,
      JSON.stringify(profiles.filter((profile) => !profile.builtin)),
    );
  } catch {
    /* ignore */
  }
}

/** Loads the profile list once per app session (and again after refresh()). */
export function ensureAgentProfiles(): Promise<void> {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    commit({ ...state, loading: true, error: null });
    try {
      if (!isTauri) {
        commit({
          profiles: sortProfiles(previewProfiles()),
          loading: false,
          error: null,
        });
        return;
      }
      const rows = await invoke<unknown>("agents_list");
      const profiles = Array.isArray(rows)
        ? rows
            .map(normalizeProfile)
            .filter((entry): entry is AgentProfile => entry !== null)
        : [];
      commit({ profiles: sortProfiles(profiles), loading: false, error: null });
    } catch (error) {
      commit({
        ...state,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}

export async function refreshAgentProfiles(): Promise<void> {
  loadPromise = null;
  await ensureAgentProfiles();
}

export async function saveAgentProfile(
  profile: AgentProfile,
): Promise<AgentProfile> {
  const payload: AgentProfile = {
    ...profile,
    builtin: false,
    schemaVersion: 1,
    createdAt: profile.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };

  let saved = payload;
  if (isTauri) {
    saved = await invoke<AgentProfile>("agents_save", { profile: payload });
  } else {
    if (profile.builtin) {
      throw new Error("built-in profiles are read-only; duplicate it first");
    }
    const others = state.profiles.filter((entry) => entry.id !== saved.id);
    const next = sortProfiles([...others, saved]);
    writePreview(next);
    commit({ ...state, profiles: next, error: null });
    return saved;
  }

  const next = sortProfiles([
    ...state.profiles.filter((entry) => entry.id !== saved.id),
    saved,
  ]);
  commit({ ...state, profiles: next, error: null });
  return saved;
}

export async function deleteAgentProfile(id: string): Promise<void> {
  if (isTauri) {
    await invoke("agents_delete", { id });
  } else {
    if (id === PREVIEW_GENERAL_ID || id === PREVIEW_ARCHITECT_ID) {
      throw new Error("built-in profiles cannot be deleted");
    }
    const next = state.profiles.filter((profile) => profile.id !== id);
    writePreview(next);
    commit({ ...state, profiles: next, error: null });
    return;
  }

  commit({
    ...state,
    profiles: state.profiles.filter((profile) => profile.id !== id),
  });
}

export function getAgentProfiles() {
  return state.profiles;
}

export function useAgentProfiles() {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );

  useEffect(() => {
    void ensureAgentProfiles();
  }, []);

  const save = useCallback(async (profile: AgentProfile) => {
    const saved = await saveAgentProfile(profile);
    await refreshAgentProfiles();
    return saved;
  }, []);

  const remove = useCallback(async (id: string) => {
    await deleteAgentProfile(id);
    await refreshAgentProfiles();
  }, []);

  return useMemo(
    () => ({
      profiles: snapshot.profiles,
      loading: snapshot.loading,
      error: snapshot.error,
      refresh: refreshAgentProfiles,
      save,
      remove,
    }),
    [snapshot, save, remove],
  );
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function resolveProfile(
  profiles: AgentProfile[],
  id?: string | null,
): AgentProfile {
  return (
    profiles.find((profile) => profile.id === id) ??
    profiles.find((profile) => profile.id === PREVIEW_GENERAL_ID) ??
    profiles.find((profile) => profile.builtin) ??
    profiles[0] ??
    PREVIEW_GENERAL
  );
}

/** The runtime still takes the old flat shape; a profile maps onto it. */
export function profileToSettings(profile: AgentProfile): AgentSettings {
  return {
    tools: profile.tools,
    permissionPolicy: profile.permissionPolicy,
    maxTurns: profile.maxTurns,
    maxTokens: profile.maxTokens,
    temperature: profile.temperature,
    thinkingLevel: profile.thinkingLevel,
    thinkingBudget: profile.thinkingBudget,
    autoCompact: profile.autoCompact,
    compactThreshold: profile.compactThreshold,
    systemPrompt: profile.systemPrompt,
    promptMode: profile.promptMode,
    mcpServers: profile.mcpServers,
    skills: profile.skills,
    mcpMode: profile.mcpMode,
    skillsMode: profile.skillsMode,
    memoryBackend: profile.memoryBackend,
    memoryLayers: profile.memoryLayers,
  };
}

export function slugify(value: string) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "agent";
}

export function uniqueProfileId(profiles: AgentProfile[], base: string) {
  const stem = slugify(base);
  let id = stem;
  let index = 2;
  while (profiles.some((profile) => profile.id === id)) {
    id = `${stem}-${index}`;
    index += 1;
  }
  return id;
}

export function duplicateProfile(
  profiles: AgentProfile[],
  source: AgentProfile,
): AgentProfile {
  const tools = source.tools.includes("*")
    ? workingToolIds()
    : source.tools.filter((tool) => tool !== "*");
  return {
    ...source,
    id: uniqueProfileId(profiles, `${source.id}-copy`),
    name: `${source.name} (copy)`,
    short: source.short.slice(0, 2),
    builtin: false,
    tools: tools.length > 0 ? tools : DEFAULT_AGENT_SETTINGS.tools,
    // A copy is a normal user agent: it states its own scope explicitly
    // instead of inheriting the managed agent's "everything".
    managed: false,
    mcpMode: "selected",
    skillsMode: "selected",
    createdAt: null,
    updatedAt: null,
  };
}

export const EMPTY_PROFILE_DEFAULTS = {
  tools: DEFAULT_AGENT_SETTINGS.tools,
  permissionPolicy: "ask" as PermissionPolicy,
  maxTurns: 40,
  maxTokens: 12_000,
  temperature: 0.2,
  thinkingLevel: "off" as ThinkingLevel,
  thinkingBudget: 0,
  autoCompact: true,
  compactThreshold: 0.8,
  systemPrompt: "",
  promptMode: "merge" as AgentPromptMode,
  mcpServers: [] as string[],
  skills: [] as string[],
  mcpMode: "selected" as AgentScope,
  skillsMode: "selected" as AgentScope,
  memoryBackend: { ...DEFAULT_MEMORY_BACKEND },
  memoryLayers: [...MEMORY_LAYER_IDS],
  provider: "",
  model: "",
};

export type AgentProfileDraft = Omit<AgentProfile, "builtin"> & {
  builtin?: boolean;
};
