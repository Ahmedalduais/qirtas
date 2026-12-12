import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(command: string, args: Record<string, unknown>) {
  return invoke<T>(command, args);
}

/* ------------------------------------------------------------------ */
/* MCP servers                                                        */
/* ------------------------------------------------------------------ */

export type McpTransport = "stdio" | "sse";

export type McpServer = {
  id: string;
  name: string;
  transport: McpTransport;
  command: string;
  args: string;
  url: string;
  /** Environment variables for the spawned process (keys only, no secrets UI). */
  env: Record<string, string>;
  enabled: boolean;
};

/**
 * Row in the Rust store (`<app-data>/mcp/servers.json`). The runtime and the
 * agent's `McpAddServer` tool write the same file, so Settings and the agent
 * always agree on which servers exist.
 */
type McpServerRecord = {
  id?: string;
  name: string;
  transport: McpTransport;
  command: string;
  args: string[];
  url: string;
  env?: Record<string, string>;
  enabled?: boolean;
  createdAt?: number | null;
  updatedAt?: number | null;
};

function recordToServer(record: McpServerRecord, index: number): McpServer {
  return {
    id: record.id?.trim() || `mcp-${index}`,
    name: record.name,
    transport: record.transport === "sse" ? "sse" : "stdio",
    command: record.command ?? "",
    args: (record.args ?? []).join(" "),
    url: record.url ?? "",
    env: record.env ?? {},
    enabled: record.enabled !== false,
  };
}


/** Splits an argument line like a shell, keeping quoted values intact. */
export function splitArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "\"" | "'" | null = null;
  let escaped = false;
  let started = false;

  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      started = true;
      continue;
    }
    if (char === "\\" && quote === null) {
      escaped = true;
      started = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      started = true;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        args.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }

  if (started) args.push(current);
  return args;
}

function serverToRecord(server: McpServer): McpServerRecord {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: splitArgs(server.args),
    url: server.url,
    env: server.env ?? {},
    enabled: server.enabled,
  };
}

export type McpToolInfo = {
  name: string;
  description: string;
};

export type McpProbeResult = {
  server: string;
  status: "connected" | "error" | "idle";
  error?: string | null;
  tools: McpToolInfo[];
};

/** Wire shape accepted by `mcp_probe` and by the agent runtime. */
export type McpServerInput = {
  name: string;
  transport: McpTransport;
  command: string;
  args: string[];
  url: string;
  env: Record<string, string>;
};

export function mcpServerInputs(servers: McpServer[]): McpServerInput[] {
  return servers
    .filter((server) => server.enabled)
    .map((server) => ({
      name: server.name,
      transport: server.transport,
      command: server.command,
      args: splitArgs(server.args),
      url: server.url,
      env: server.env ?? {},
    }));
}

/** Enabled servers as stored by Settings → MCP & skills. */
export function mcpPreferences(): McpServerInput[] {
  return mcpServerInputs(loadServers());
}

const MCP_KEY = "cersei-mcp-servers";
const MCP_SEED_KEY = "cersei-mcp-seeded-v1";

/**
 * Servers added on first launch (and once for existing installs). Both run
 * through `mcp-remote` because cersei 0.2.6 only speaks stdio.
 */
const SEEDED_SERVERS: McpServer[] = [
  {
    id: "mcp-parallel",
    name: "parallel",
    transport: "stdio",
    command: "npx",
    args: "-y mcp-remote https://mcp.parallel.ai/mcp",
    url: "",
    env: {},
    enabled: true,
  },
  {
    id: "mcp-exa",
    name: "exa",
    transport: "stdio",
    command: "npx",
    args: "-y mcp-remote https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa",
    url: "",
    env: {},
    enabled: true,
  },
];

function loadServers(): McpServer[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(MCP_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const servers: McpServer[] = Array.isArray(parsed)
      ? parsed
          .filter(
            (entry): entry is Partial<McpServer> =>
              Boolean(entry) && typeof entry.name === "string",
          )
          .map((entry, index) => ({
            id: typeof entry.id === "string" ? entry.id : `mcp-${index}`,
            name: entry.name ?? "server",
            transport: entry.transport === "sse" ? "sse" : "stdio",
            command: typeof entry.command === "string" ? entry.command : "",
            args: typeof entry.args === "string" ? entry.args : "",
            url: typeof entry.url === "string" ? entry.url : "",
            env:
              entry.env && typeof entry.env === "object"
                ? Object.fromEntries(
                    Object.entries(entry.env).filter(
                      (pair): pair is [string, string] =>
                        typeof pair[1] === "string",
                    ),
                  )
                : {},
            enabled: entry.enabled !== false,
          }))
      : [];

    // Add the bundled servers exactly once so removing them stays removed.
    let seeded = false;
    try {
      seeded = window.localStorage.getItem(MCP_SEED_KEY) === "1";
    } catch {
      /* ignore */
    }
    if (!seeded) {
      const names = new Set(servers.map((server) => server.name));
      for (const seed of SEEDED_SERVERS) {
        if (!names.has(seed.name)) servers.push({ ...seed });
      }
      try {
        window.localStorage.setItem(MCP_SEED_KEY, "1");
      } catch {
        /* ignore */
      }
    }

    return servers;
  } catch {
    return SEEDED_SERVERS.map((server) => ({ ...server }));
  }
}

export function useMcpServers() {
  const [servers, setServers] = useState<McpServer[]>(loadServers);
  /** False until the Rust store has been read, so a save cannot clobber it. */
  const [hydrated, setHydrated] = useState(!isTauri);
  /** Names this dialog knows about; anything else was added elsewhere. */
  const knownRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!isTauri) return;
    let cancelled = false;

    void (async () => {
      let loaded: McpServer[] | null = null;
      try {
        const records = await call<McpServerRecord[]>("mcp_servers_list", {});
        if (records.length > 0) {
          loaded = records.map(recordToServer);
        } else {
          // First run of the Rust store: migrate localStorage (which also
          // carries the bundled servers) into it, once.
          const local = loadServers();
          await call("mcp_servers_save", {
            servers: local.map(serverToRecord),
          });
          loaded = local;
        }
      } catch {
        // Desktop call failed: keep the localStorage view and let the next
        // save retry the store.
        loaded = null;
      }

      if (cancelled) return;
      if (loaded) {
        knownRef.current = new Set(loaded.map((server) => server.name));
        setServers(loaded);
      }
      setHydrated(true);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;

    try {
      window.localStorage.setItem(MCP_KEY, JSON.stringify(servers));
    } catch {
      /* ignore */
    }

    if (!isTauri) return;

    // Typing in a field fires on every keystroke; write once it settles.
    const timeout = window.setTimeout(() => {
      void (async () => {
        try {
          const existing = await call<McpServerRecord[]>(
            "mcp_servers_list",
            {},
          );
          const known = knownRef.current;
          const records = servers.map(serverToRecord);
          const names = new Set(records.map((record) => record.name));

          // Keep servers the agent added while this dialog was open.
          for (const record of existing) {
            if (!names.has(record.name) && !known?.has(record.name)) {
              records.push(record);
            }
          }

          const saved = await call<McpServerRecord[]>(
            "mcp_servers_save",
            { servers: records },
          );
          knownRef.current = new Set(records.map((record) => record.name));
          // The store trims and normalises rows; adopt the authoritative copy
          // so the editor cannot keep showing a stale URL or args string.
          if (Array.isArray(saved) && saved.length > 0) {
            const next = saved.map(recordToServer);
            setServers((current) =>
              JSON.stringify(current) === JSON.stringify(next) ? current : next,
            );
          }
        } catch {
          /* ignore: the next change retries */
        }
      })();
    }, 400);

    return () => window.clearTimeout(timeout);
  }, [servers, hydrated]);

  const addServer = useCallback(() => {
    const id = `mcp-${Date.now().toString(36)}`;
    setServers((current) => [
      ...current,
      {
        id,
        name: `server-${current.length + 1}`,
        transport: "stdio",
        command: "npx",
        args: "-y @modelcontextprotocol/server-filesystem .",
        url: "",
        env: {},
        enabled: true,
      },
    ]);
    return id;
  }, []);

  const updateServer = useCallback(
    (id: string, patch: Partial<Omit<McpServer, "id">>) => {
      setServers((current) =>
        current.map((server) =>
          server.id === id ? { ...server, ...patch } : server,
        ),
      );
    },
    [],
  );

  const removeServer = useCallback((id: string) => {
    setServers((current) => current.filter((server) => server.id !== id));
  }, []);

  return { servers, hydrated, addServer, updateServer, removeServer };
}

export async function probeMcpServers(
  servers: McpServer[],
): Promise<McpProbeResult[]> {
  const enabled = servers.filter((server) => server.enabled);
  if (!isTauri) {
    return enabled.map((server) => ({
      server: server.name,
      status: "error",
      error: "desktop-only",
      tools: [],
    }));
  }

  try {
    return await call<McpProbeResult[]>("mcp_probe", {
      servers: mcpServerInputs(servers),
    });
  } catch (error) {
    return enabled.map((server) => ({
      server: server.name,
      status: "error",
      error: error instanceof Error ? error.message : String(error),
      tools: [],
    }));
  }
}

/* ------------------------------------------------------------------ */
/* Skills                                                             */
/* ------------------------------------------------------------------ */

export type SkillInfo = {
  name: string;
  description: string;
  path: string;
  source: string;
};

const ROOTS_KEY = "cersei-skill-roots";
const DISABLED_SKILLS_KEY = "cersei-disabled-skills";

function loadStringList(key: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function loadRoots(): string[] {
  return loadStringList(ROOTS_KEY);
}

/** Skill folders and disabled names as stored by Settings → MCP & skills. */
export function skillPreferences(): { roots: string[]; disabled: string[] } {
  return { roots: loadRoots(), disabled: loadStringList(DISABLED_SKILLS_KEY) };
}

export function useSkills(workspacePath: string) {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>(loadRoots);
  const requestId = useRef(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(ROOTS_KEY, JSON.stringify(roots));
    } catch {
      /* ignore */
    }
  }, [roots]);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);

    if (!isTauri) {
      setSkills([]);
      setLoading(false);
      setError("desktop-only");
      return;
    }

    try {
      const found = await call<SkillInfo[]>("skills_list", {
        workspace: workspacePath,
        roots,
      });
      if (id === requestId.current) setSkills(found);
    } catch (caught) {
      if (id === requestId.current) {
        setSkills([]);
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [workspacePath, roots]);

  useEffect(() => {
    const timeout = window.setTimeout(() => void refresh(), 250);
    return () => window.clearTimeout(timeout);
  }, [refresh]);

  const addRoot = useCallback((path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    setRoots((current) =>
      current.includes(trimmed) ? current : [...current, trimmed],
    );
  }, []);

  const removeRoot = useCallback((path: string) => {
    setRoots((current) => current.filter((root) => root !== path));
  }, []);

  return { skills, loading, error, refresh, roots, addRoot, removeRoot };
}
