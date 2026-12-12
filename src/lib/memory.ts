import { useCallback, useEffect, useState } from "react";

/**
 * Memory is shared by every agent, so it lives in one localStorage record
 * rather than inside an agent profile.
 *
 * `layers` is the CLAUDE.md hierarchy (tier 3). It is not a list of memory
 * tiers: the three tiers are graph, flat files, and instructions.
 */
export type MemoryLayerId =
  | "managed"
  | "user"
  | "project"
  | "local"
  | "agents"
  | "memory";

/**
 * The backends `cersei-memory` documents:
 * - `off`    — no recall and no writing (the agent never touches memory)
 * - `full`   — `MemoryManager` (graph + flat files + CLAUDE.md)
 * - `graph`  — `GraphMemory` only
 * - `flat`   — flat files (`MEMORY.md` + topic files) only
 * - `custom` — flat files under a directory you choose
 */
export type MemoryBackendKind = "off" | "full" | "graph" | "flat" | "custom";

export type MemoryBackend = {
  kind: MemoryBackendKind;
  /** `.grafeo` file for full/graph, a directory for flat/custom. */
  path: string;
};

export type MemoryPreferences = {
  layers: MemoryLayerId[];
  backend: MemoryBackend;
};

export const MEMORY_LAYER_IDS: MemoryLayerId[] = [
  "managed",
  "user",
  "project",
  "local",
  "agents",
  "memory",
];

export const MEMORY_BACKEND_KINDS: MemoryBackendKind[] = [
  "off",
  "full",
  "graph",
  "flat",
  "custom",
];

export const DEFAULT_MEMORY_BACKEND: MemoryBackend = {
  kind: "full",
  path: ".qirtas/memory.grafeo",
};

export const DEFAULT_MEMORY_PREFERENCES: MemoryPreferences = {
  layers: [...MEMORY_LAYER_IDS],
  backend: { ...DEFAULT_MEMORY_BACKEND },
};

const STORAGE_KEY = "cersei-memory-preferences";
const EVENT = "cersei:memory-preferences";

export function isMemoryBackendKind(value: unknown): value is MemoryBackendKind {
  return (
    typeof value === "string" &&
    (MEMORY_BACKEND_KINDS as string[]).includes(value)
  );
}

/** Graph backends store a `.grafeo` file; the runtime forces the extension. */
export function graphPath(path: string): string {
  const withoutJson = path.trim().replace(/\.json$/i, "");
  if (!withoutJson) return DEFAULT_MEMORY_BACKEND.path;
  return /\.grafeo$/i.test(withoutJson)
    ? withoutJson
    : `${withoutJson}.grafeo`;
}

function normalizeBackend(value: unknown, legacy: unknown): MemoryBackend {
  const record = (value ?? {}) as Partial<MemoryBackend>;
  const kind = isMemoryBackendKind(record.kind)
    ? record.kind
    : DEFAULT_MEMORY_BACKEND.kind;
  const usesGraph = kind === "full" || kind === "graph";
  const raw = (record.path ?? "").trim();
  // A graph file is not a folder: switching to a file backend resets the
  // path so the runtime does not create a directory named `memory.grafeo`.
  const path = usesGraph
    ? graphPath(raw || DEFAULT_MEMORY_BACKEND.path)
    : raw.toLowerCase().endsWith(".grafeo")
      ? ""
      : raw;

  // Legacy builds stored `{ graph: { enabled, path } }`.
  if (!value && legacy && typeof legacy === "object") {
    const graph = legacy as { enabled?: boolean; path?: string };
    if (graph.enabled === false) {
      return { kind: "flat", path: "" };
    }
    return { kind: "full", path: graphPath(graph.path ?? "") };
  }

  return { kind, path };
}

function normalize(value: unknown): MemoryPreferences {
  if (!value || typeof value !== "object") return DEFAULT_MEMORY_PREFERENCES;
  const record = value as Partial<MemoryPreferences> & {
    graph?: { enabled?: boolean; path?: string };
  };
  const layers = Array.isArray(record.layers)
    ? MEMORY_LAYER_IDS.filter((layer) => record.layers?.includes(layer))
    : DEFAULT_MEMORY_PREFERENCES.layers;
  return {
    layers,
    backend: normalizeBackend(record.backend, record.graph),
  };
}

export function readMemoryPreferences(): MemoryPreferences {
  if (typeof window === "undefined") return DEFAULT_MEMORY_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? normalize(JSON.parse(raw)) : DEFAULT_MEMORY_PREFERENCES;
  } catch {
    return DEFAULT_MEMORY_PREFERENCES;
  }
}

export function writeMemoryPreferences(next: MemoryPreferences) {
  if (typeof window === "undefined") return;
  const value = normalize(next);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  window.dispatchEvent(new CustomEvent(EVENT));
}

export function useMemoryPreferences() {
  const [preferences, setPreferences] = useState<MemoryPreferences>(() =>
    readMemoryPreferences(),
  );

  useEffect(() => {
    const sync = () => setPreferences(readMemoryPreferences());
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const update = useCallback(
    (patch: {
      layers?: MemoryLayerId[];
      backend?: Partial<MemoryBackend>;
    }) => {
      const current = readMemoryPreferences();
      const next: MemoryPreferences = {
        layers: patch.layers ?? current.layers,
        backend: { ...current.backend, ...(patch.backend ?? {}) },
      };
      writeMemoryPreferences(next);
      setPreferences(next);
    },
    [],
  );

  return { preferences, update };
}
