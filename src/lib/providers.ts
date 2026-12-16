import { useCallback, useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

export type ProviderKind = "google" | "grok" | "openkilo" | "ollama" | "custom";

export type ProviderHeader = {
  name: string;
  value: string;
};

export type Provider = {
  /** Unique instance id. Built-ins use their kind; added providers get a unique id. */
  id: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  models: string[];
  /**
   * Ids the catalogue flagged as free. Kilo marks some free routes with
   * `isFree` but no `:free` suffix, so the flag has to be saved with the list
   * or a reload would drop them.
   */
  freeModels: string[];
  headers: ProviderHeader[];
  /** When true the key lives in the OS credential store, not localStorage. */
  secure: boolean;
};

export const PROVIDER_DEFAULTS: Record<
  ProviderKind,
  { name: string; baseUrl: string; model?: string }
> = {
  google: {
    name: "Google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
  grok: {
    name: "Grok",
    baseUrl: "https://api.x.ai/v1",
  },
  // OpenRouter-compatible gateway run by Kilo. The shared `anonymous` key only
  // serves free models, so that key gets a filtered catalogue while a real Kilo
  // key sees everything the account can call.
  openkilo: {
    name: "Kilo",
    baseUrl: "https://api.kilo.ai/api/openrouter",
  },
  // A local Ollama server speaks the OpenAI wire format on `/v1`. The key is a
  // placeholder: Ollama ignores it, but the OpenAI client always sends one.
  ollama: {
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.2",
  },
  custom: {
    name: "Custom",
    baseUrl: "",
  },
};

const PROVIDER_ORDER: ProviderKind[] = [
  "google",
  "grok",
  "openkilo",
  "ollama",
  "custom",
];

/** Providers that work without a user-supplied key. */
const PROVIDER_DEFAULT_KEYS: Partial<Record<ProviderKind, string>> = {
  openkilo: "anonymous",
  ollama: "ollama",
};

const STORAGE_KEY = "cersei-providers";
const DEFAULT_KEY = "cersei-default-provider";

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function defaultProvider(kind: ProviderKind, id: string = kind): Provider {
  return {
    id,
    kind,
    name: PROVIDER_DEFAULTS[kind].name,
    baseUrl: PROVIDER_DEFAULTS[kind].baseUrl,
    apiKey: PROVIDER_DEFAULT_KEYS[kind] ?? "",
    model: PROVIDER_DEFAULTS[kind].model ?? "",
    models: [],
    freeModels: [],
    headers: [],
    secure: false,
  };
}

function defaults(): Provider[] {
  return PROVIDER_ORDER.map((kind) => defaultProvider(kind));
}

function isProviderKind(value: unknown): value is ProviderKind {
  return (
    typeof value === "string" &&
    (PROVIDER_ORDER as string[]).includes(value)
  );
}

function uniqueProviderId(kind: ProviderKind): string {
  const suffix =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${kind}-${suffix}`;
}

/** True for the five built-in slots, which cannot be removed. */
export function isBuiltinProviderId(id: string): boolean {
  return (PROVIDER_ORDER as string[]).includes(id);
}

function normalizeSavedProvider(
  base: Provider,
  saved: Partial<Provider>,
  id: string,
): Provider {
  const merged: Provider = {
    ...base,
    id,
    name: typeof saved.name === "string" ? saved.name : base.name,
    baseUrl:
      typeof saved.baseUrl === "string" ? saved.baseUrl : base.baseUrl,
    apiKey:
      typeof saved.apiKey === "string" && saved.apiKey
        ? saved.apiKey
        : base.apiKey,
    model:
      typeof saved.model === "string" && saved.model
        ? saved.model
        : base.model,
    models: Array.isArray(saved.models)
      ? saved.models.filter(
          (model): model is string => typeof model === "string",
        )
      : [],
    freeModels: Array.isArray(saved.freeModels)
      ? saved.freeModels.filter(
          (model): model is string => typeof model === "string",
        )
      : [],
    headers: Array.isArray(saved.headers)
      ? saved.headers
          .filter(
            (header): header is ProviderHeader =>
              Boolean(header) &&
              typeof header.name === "string" &&
              typeof header.value === "string",
          )
          .map((header) => ({ name: header.name, value: header.value }))
      : [],
    secure: saved.secure === true,
  };

  // The shared `anonymous` key cannot call paid routes, so a saved
  // catalogue is cleaned on load. A real Kilo key keeps its whole list.
  if (usesSharedKiloKey(merged)) {
    merged.models = filterProviderModels(merged, merged.models);
    if (merged.model && !merged.models.includes(merged.model)) {
      merged.model = merged.models[0] ?? "";
    }
  }

  return merged;
}

export function loadProviders(): Provider[] {
  const fallback = defaults();
  if (typeof window === "undefined") return fallback;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;

    const savedList = parsed.filter(
      (entry): entry is Partial<Provider> =>
        Boolean(entry) && typeof entry === "object",
    );
    const used = new Set<Partial<Provider>>();
    const usedIds = new Set<string>();

    // Built-in slots first (id === kind), merged from the first saved entry
    // of that kind. Legacy storage only ever had these five.
    const providers: Provider[] = PROVIDER_ORDER.map((kind) => {
      const base = defaultProvider(kind);
      const saved = savedList.find(
        (entry) =>
          !used.has(entry) &&
          entry.kind === kind &&
          (entry.id === kind || typeof entry.id !== "string" || !entry.id),
      );
      if (!saved) return base;
      used.add(saved);
      usedIds.add(kind);
      return normalizeSavedProvider(base, saved, kind);
    });

    // Every remaining saved entry is an added provider instance: keep it with
    // its own unique id so several providers of the same kind can coexist.
    for (const saved of savedList) {
      if (used.has(saved) || !isProviderKind(saved.kind)) continue;
      const kind = saved.kind;
      let id =
        typeof saved.id === "string" && saved.id.trim()
          ? saved.id.trim()
          : "";
      if (!id || usedIds.has(id)) id = uniqueProviderId(kind);
      used.add(saved);
      usedIds.add(id);
      providers.push(
        normalizeSavedProvider(defaultProvider(kind, id), saved, id),
      );
    }

    return providers;
  } catch {
    return fallback;
  }
}

export function saveProviders(providers: Provider[]) {
  try {
    // Never write a key to localStorage when it is marked secure.
    const sanitized = providers.map((provider) =>
      provider.secure ? { ...provider, apiKey: "" } : provider,
    );
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    /* ignore */
  }
}

function loadDefaultId(providers: Provider[]): string {
  if (typeof window === "undefined") return "google";
  const raw = window.localStorage.getItem(DEFAULT_KEY);
  if (raw && providers.some((provider) => provider.id === raw)) return raw;
  // Legacy values were kind names, which are also the built-in ids.
  if (raw && isProviderKind(raw)) return raw;
  return providers[0]?.id ?? "google";
}

/* ------------------------------------------------------------------ */
/* Secret storage (OS credential manager)                             */
/* ------------------------------------------------------------------ */

async function invokeSecret<T>(command: string, args: Record<string, unknown>) {
  return invoke<T>(command, args);
}

const accountFor = (id: string) => `provider:${id}`;

export async function secretSet(id: string, secret: string) {
  if (!isTauri) return false;
  try {
    await invokeSecret("secret_set", { account: accountFor(id), secret });
    return true;
  } catch {
    return false;
  }
}

export async function secretGet(id: string) {
  if (!isTauri) return null;
  try {
    return await invokeSecret<string | null>("secret_get", {
      account: accountFor(id),
    });
  } catch {
    return null;
  }
}

export async function secretDelete(id: string) {
  if (!isTauri) return false;
  try {
    await invokeSecret("secret_delete", { account: accountFor(id) });
    return true;
  } catch {
    return false;
  }
}

export async function secretsAvailable() {
  if (!isTauri) return false;
  try {
    return await invokeSecret<boolean>("secrets_available", {});
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Hook                                                               */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Shared store                                                        */
/* ------------------------------------------------------------------ */

/**
 * Providers live in one module-level store so the chat pane and the settings
 * dialog always see the same configuration. Separate `useState` copies used to
 * drift, which let a stale chat pane send a model that Settings had replaced.
 */
type ProviderState = {
  providers: Provider[];
  defaultId: string;
  secretsReady: boolean;
};

const initialProviders = loadProviders();

let providerState: ProviderState = {
  providers: initialProviders,
  defaultId: loadDefaultId(initialProviders),
  secretsReady: false,
};

const providerListeners = new Set<() => void>();

function emitProviders() {
  for (const listener of providerListeners) listener();
}

function setProviderState(patch: Partial<ProviderState>) {
  const previous = providerState;
  providerState = { ...providerState, ...patch };
  if (patch.providers && patch.providers !== previous.providers) {
    saveProviders(providerState.providers);
  }
  if (patch.defaultId) {
    try {
      window.localStorage.setItem(DEFAULT_KEY, patch.defaultId);
    } catch {
      /* ignore */
    }
  }
  emitProviders();
}

function subscribeProviders(listener: () => void) {
  providerListeners.add(listener);
  return () => {
    providerListeners.delete(listener);
  };
}

let secretsHydration: Promise<void> | null = null;

/** Pulls secure keys out of the credential store once per app run. */
function hydrateSecrets() {
  secretsHydration ??= (async () => {
    const available = await secretsAvailable();
    setProviderState({ secretsReady: available });
    if (!available) return;

    const entries = await Promise.all(
      providerState.providers.map(
        async (provider) =>
          [provider.id, await secretGet(provider.id)] as const,
      ),
    );
    const found = new Map(
      entries.filter((entry): entry is readonly [string, string] =>
        Boolean(entry[1]),
      ),
    );
    if (found.size === 0) return;

    setProviderState({
      providers: providerState.providers.map((provider) =>
        provider.secure && !provider.apiKey && found.has(provider.id)
          ? { ...provider, apiKey: found.get(provider.id) ?? "" }
          : provider,
      ),
    });
  })().catch(() => {
    setProviderState({ secretsReady: false });
  });
  return secretsHydration;
}

export function useProviders() {
  const state = useSyncExternalStore(
    subscribeProviders,
    () => providerState,
    () => providerState,
  );

  useEffect(() => {
    void hydrateSecrets();
  }, []);

  // Persist keys for providers marked secure (debounced while typing).
  useEffect(() => {
    if (!state.secretsReady) return;
    const timeout = window.setTimeout(() => {
      for (const provider of state.providers) {
        if (!provider.secure) continue;
        if (provider.apiKey.trim()) {
          void secretSet(provider.id, provider.apiKey);
        } else {
          void secretDelete(provider.id);
        }
      }
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [state.providers, state.secretsReady]);

  const updateProvider = useCallback(
    (id: string, patch: Partial<Omit<Provider, "id" | "kind">>) => {
      setProviderState({
        providers: providerState.providers.map((provider) =>
          provider.id === id ? { ...provider, ...patch } : provider,
        ),
      });
    },
    [],
  );

  const addProvider = useCallback((kind: ProviderKind): Provider => {
    const existing = providerState.providers.filter(
      (provider) => provider.kind === kind,
    );
    const base = defaultProvider(kind, uniqueProviderId(kind));
    const provider: Provider = {
      ...base,
      name:
        existing.length > 0
          ? `${base.name} ${existing.length + 1}`
          : base.name,
    };
    setProviderState({ providers: [...providerState.providers, provider] });
    return provider;
  }, []);

  const removeProvider = useCallback((id: string) => {
    // The five built-in slots always stay; only added instances can go.
    if (isBuiltinProviderId(id)) return;
    const providers = providerState.providers.filter(
      (provider) => provider.id !== id,
    );
    if (providers.length === providerState.providers.length) return;
    void secretDelete(id);
    setProviderState({
      providers,
      ...(providerState.defaultId === id
        ? { defaultId: providers[0]?.id ?? "google" }
        : {}),
    });
  }, []);

  const setDefaultId = useCallback((id: string) => {
    setProviderState({ defaultId: id });
  }, []);

  return {
    providers: state.providers,
    updateProvider,
    addProvider,
    removeProvider,
    defaultId: state.defaultId,
    setDefaultId,
    secretsReady: state.secretsReady,
  };
}

/* ------------------------------------------------------------------ */
/* Requests                                                           */
/* ------------------------------------------------------------------ */

function normalizeBaseUrl(url: string) {
  return url.trim().replace(/\/+$/, "").replace(/\/models$/i, "");
}

/**
 * Accepts the model formats the docs mention (`google/gemini-2.0-flash`,
 * `models/gemini-2.0-flash`) and reduces them to the bare id the API expects.
 */
export function normalizeModelId(
  provider: Provider,
  model = provider.model,
): string {
  let id = model.trim().replace(/^models\//i, "");
  if (provider.kind === "google") id = id.replace(/^google\//i, "");
  if (provider.kind === "grok") id = id.replace(/^(xai|grok)\//i, "");
  return id;
}

/**
 * Google's Gemini endpoint answers a non-Gemini id with a confusing
 * `models/<id> is not found for API version v1beta` 404. Catch the obvious
 * mismatch in the UI so the chat shows an actionable hint instead.
 */
export function modelLooksCompatible(
  provider: Provider,
  model = provider.model,
): boolean {
  const id = normalizeModelId(provider, model).toLowerCase();
  if (!id) return false;
  if (usesSharedKiloKey(provider)) {
    return (
      looksFree(id) ||
      provider.freeModels.some((entry) => entry.toLowerCase() === id)
    );
  }
  if (provider.kind !== "google") return true;
  return /^(gemini|gemma|learnlm)/.test(id);
}

/**
 * True when the provider is Kilo *and* still on the shared `anonymous` key.
 * Only that key is limited to free routes; a real Kilo key may call paid ones.
 */
function usesSharedKiloKey(
  provider: Pick<Provider, "kind" | "baseUrl" | "apiKey">,
): boolean {
  return isKiloEndpoint(provider) && provider.apiKey.trim() === "anonymous";
}

/**
 * True for the Kilo gateway, whether it was picked as the built-in `openkilo`
 * provider or typed into the Custom tab. The shared `anonymous` key only
 * authorises `:free` ids, so filtering has to follow the endpoint and not just
 * the tab.
 */
export function isKiloEndpoint(
  provider: Pick<Provider, "kind" | "baseUrl">,
): boolean {
  if (provider.kind === "openkilo") return true;
  try {
    const host = new URL(normalizeBaseUrl(provider.baseUrl)).hostname.toLowerCase();
    return host === "kilo.ai" || host.endsWith(".kilo.ai");
  } catch {
    return false;
  }
}

/** Kilo's shared `anonymous` key only authorises `:free` model ids. */
export function isFreeModel(id: string): boolean {
  return id.trim().toLowerCase().endsWith(":free");
}

/**
 * Looser check for an id that came back from Kilo's catalogue or storage.
 *
 * Kilo's main free form is `vendor/model:free`, but some routes end in `/free`
 * or `-free`; a handful are free only via the catalogue's `isFree` flag and are
 * remembered in `provider.freeModels`.
 */
function looksFree(id: string): boolean {
  const value = id.trim().toLowerCase();
  if (!value) return false;
  return value.endsWith(":free") || /(^|[/-])free$/.test(value);
}

/**
 * Trims a saved catalogue down to what the configured key can actually use.
 * OpenKilo defaults to the public `anonymous` key, which rejects every paid
 * model with `401 PAID_MODEL_AUTH_REQUIRED`.
 */
export function filterProviderModels(
  provider: Provider,
  models: string[],
): string[] {
  if (!usesSharedKiloKey(provider)) return models;
  const knownFree = new Set(provider.freeModels ?? []);
  return models.filter((id) => knownFree.has(id) || looksFree(id));
}

export function providerHeaders(provider: Provider): Record<string, string> {
  const headers: Record<string, string> = {};
  if (provider.kind !== "google" && provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }
  for (const header of provider.headers) {
    const name = header.name.trim();
    if (name) headers[name] = header.value;
  }
  return headers;
}

/** A catalogue entry plus the provider's own free/paid signal. */
export type ProviderModel = { id: string; free: boolean };

type RawProbeModel =
  | string
  | { id?: unknown; name?: unknown; free?: unknown; isFree?: unknown };

type ProviderProbeResult = { models: ProviderModel[]; latencyMs: number };

function toProbeModels(list: unknown[]): ProviderModel[] {
  const models: ProviderModel[] = [];

  for (const entry of list) {
    let id = "";
    let free = false;

    if (typeof entry === "string") {
      id = entry;
    } else if (entry && typeof entry === "object") {
      const record = entry as Exclude<RawProbeModel, string>;
      const value = record.id ?? record.name ?? "";
      id = typeof value === "string" ? value : "";
      free = record.free === true || record.isFree === true;
    }

    id = id.trim().replace(/^models\//i, "");
    if (!id) continue;

    const model = { id, free: free || looksFree(id) };
    if (!models.some((existing) => existing.id === model.id)) models.push(model);
  }

  return models;
}

function selectModels(provider: Provider, models: ProviderModel[]): string[] {
  // Only the shared Kilo key is restricted to free routes; a real Kilo key can
  // call paid models too.
  if (!usesSharedKiloKey(provider)) return models.map((model) => model.id);
  return models.filter((model) => model.free).map((model) => model.id);
}

/**
 * Model catalogue probe. Inside Tauri this runs in Rust because some providers
 * (e.g. api.kilo.ai) reach the network fine but send no CORS headers, so a
 * webview `fetch()` fails with an opaque error while `curl` succeeds.
 */
async function probeProviderModels(
  provider: Provider,
  signal?: AbortSignal,
): Promise<ProviderProbeResult> {
  const base = normalizeBaseUrl(provider.baseUrl);
  const key = provider.apiKey.trim();
  if (!base) throw new Error("missing-url");
  if (!key) throw new Error("missing-key");

  if (isTauri) {
    const result = await invoke<{ models: RawProbeModel[]; latencyMs: number }>(
      "provider_models",
      {
        provider: {
          kind: provider.kind,
          baseUrl: base,
          apiKey: key,
          model: provider.model,
        },
      },
    );
    const models = toProbeModels(result.models);
    return { models, latencyMs: result.latencyMs };
  }

  const started = performance.now();
  const headers = providerHeaders(provider);
  let url = `${base}/models`;

  if (provider.kind === "google") {
    url = `${base}/models?key=${encodeURIComponent(key)}`;
  }

  const response = await fetch(url, { headers, signal });
  if (!response.ok) throw new Error(`http-${response.status}`);

  const payload: unknown = await response.json();
  const data = payload as {
    models?: unknown;
    data?: unknown;
  };

  const list: unknown[] = Array.isArray(data.models)
    ? data.models
    : Array.isArray(data.data)
      ? data.data
      : [];

  return {
    models: toProbeModels(list),
    latencyMs: Math.round(performance.now() - started),
  };
}

/**
 * Fetches the model catalogue for a provider. Google exposes `{ models: [] }`
 * while OpenAI-compatible endpoints (Grok, custom) expose `{ data: [] }`.
 *
 * The free flag is returned as well, because Kilo marks some free routes with
 * `isFree` alone and the id would otherwise look paid on the next reload.
 */
export type ProviderCatalogue = { models: string[]; freeModels: string[] };

export async function fetchProviderModels(
  provider: Provider,
  signal?: AbortSignal,
): Promise<ProviderCatalogue> {
  const { models } = await probeProviderModels(provider, signal);
  return {
    models: selectModels(provider, models),
    freeModels: models.filter((model) => model.free).map((model) => model.id),
  };
}

export type ConnectionResult = {
  ok: boolean;
  latency: number;
  models: number;
  error?: string;
};

/** Measures a real round-trip against the provider's model endpoint. */
export async function testProviderConnection(
  provider: Provider,
): Promise<ConnectionResult> {
  try {
    const { models, latencyMs } = await probeProviderModels(provider);
    return {
      ok: true,
      latency: latencyMs,
      models: selectModels(provider, models).length,
    };
  } catch (error) {
    return {
      ok: false,
      latency: 0,
      models: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export type ModelValidation = "valid" | "missing" | "unknown";

/** Confirms that the configured model id exists for the provider. */
export async function validateProviderModel(
  provider: Provider,
): Promise<ModelValidation> {
  const base = normalizeBaseUrl(provider.baseUrl);
  const key = provider.apiKey.trim();
  const model = normalizeModelId(provider);
  if (!base) throw new Error("missing-url");
  if (!key) throw new Error("missing-key");
  if (!model) throw new Error("missing-model");

  // Inside Tauri the catalogue comes from Rust, so providers without CORS
  // headers can still be validated.
  if (isTauri) {
    try {
      const { models } = await fetchProviderModels(provider);
      if (models.length === 0) return "unknown";
      return models.includes(model) ? "valid" : "missing";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/HTTP 401|HTTP 403/.test(message)) throw new Error("http-401");
      return "unknown";
    }
  }

  const headers = providerHeaders(provider);
  const url =
    provider.kind === "google"
      ? `${base}/models/${encodeURIComponent(model)}?key=${encodeURIComponent(key)}`
      : `${base}/models/${encodeURIComponent(model)}`;

  try {
    const response = await fetch(url, { headers });
    if (response.ok) return "valid";
    if (response.status === 404) return "missing";
    if (response.status === 401 || response.status === 403) {
      throw new Error(`http-${response.status}`);
    }
    return "unknown";
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("http-")) throw error;
    return "unknown";
  }
}
