import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowsClockwise,
  CheckCircle,
  CircleNotch,
  Cube,
  Eye,
  EyeSlash,
  GoogleLogo,
  Key,
  Lightning,
  LockKey,
  PlugsConnected,
  Plus,
  SealCheck,
  Star,
  Trash,
  WarningCircle,
  XLogo,
} from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import {
  PROVIDER_DEFAULTS,
  fetchProviderModels,
  isBuiltinProviderId,
  isKiloEndpoint,
  modelLooksCompatible,
  secretDelete,
  secretSet,
  testProviderConnection,
  validateProviderModel,
  useProviders,
  type ModelValidation,
  type ProviderKind,
} from "@/lib/providers";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Field,
  PrimaryButton,
  SettingsHero,
  ToggleRow,
  inputClass,
} from "@/components/chat/settings/controls";
import { cn } from "@/lib/utils";

type Status = "idle" | "loading" | "ready" | "empty" | "error";
type TestState =
  | { state: "idle" }
  | { state: "testing" }
  | { state: "done"; ok: boolean; latency: number; models: number; error?: string };
type ValidationState = ModelValidation | "idle" | "checking" | "error";

const PROVIDER_KEYS: Record<ProviderKind, { label: TKey; icon: ReactNode }> = {
  google: {
    label: "providers.google",
    icon: <GoogleLogo weight="bold" className="size-3.5" />,
  },
  grok: {
    label: "providers.grok",
    icon: <XLogo weight="bold" className="size-3.5" />,
  },
  openkilo: {
    label: "providers.openkilo",
    icon: <Lightning weight="fill" className="size-3.5" />,
  },
  ollama: {
    label: "providers.ollama",
    icon: <Cube weight="regular" className="size-3.5" />,
  },
  custom: {
    label: "providers.custom",
    icon: <PlugsConnected weight="regular" className="size-3.5" />,
  },
};

export function ProvidersSettings() {
  const { t } = useI18n();
  const {
    providers,
    updateProvider,
    addProvider,
    removeProvider,
    defaultId,
    setDefaultId,
    secretsReady,
  } = useProviders();
  const [selectedId, setSelectedId] = useState<string>(defaultId);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [showKey, setShowKey] = useState(false);
  const [test, setTest] = useState<TestState>({ state: "idle" });
  const [validation, setValidation] = useState<ValidationState>("idle");
  const [secureError, setSecureError] = useState(false);
  /** Reason the last catalogue fetch failed (HTTP status, CORS, timeout…). */
  const [fetchError, setFetchError] = useState<string | null>(null);

  const selected = providers.find((entry) => entry.id === selectedId) ?? providers[0];
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!showAddMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!addMenuRef.current?.contains(event.target as Node)) {
        setShowAddMenu(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowAddMenu(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showAddMenu]);

  const handleAddProvider = (kind: ProviderKind) => {
    const provider = addProvider(kind);
    setShowAddMenu(false);
    setSelectedId(provider.id);
    setShowKey(false);
  };

  const runFetch = async () => {
    const provider = selectedRef.current;
    if (!provider) return;
    if (!provider.baseUrl.trim() || !provider.apiKey.trim()) {
      setStatus("idle");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStatus("loading");

    try {
      const { models, freeModels } = await fetchProviderModels(
        provider,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setFetchError(null);
      updateProvider(provider.id, {
        models,
        freeModels,
        model: provider.model.trim() ? provider.model : (models[0] ?? ""),
      });
      setStatus(models.length > 0 ? "ready" : "empty");
    } catch (error) {
      if (controller.signal.aborted) return;
      setFetchError(error instanceof Error ? error.message : String(error));
      setStatus("error");
    }
  };

  useEffect(() => {
    setTest({ state: "idle" });
    setValidation("idle");
    setFetchError(null);

    // Kilo's catalogue takes ~25s to download, so an existing list is reused
    // instead of re-fetching every time the settings pane opens. The refresh
    // button still forces a new fetch.
    if (selectedRef.current?.models.length) {
      setStatus("ready");
      return () => abortRef.current?.abort();
    }

    setStatus("idle");
    const timeout = window.setTimeout(() => {
      void runFetch();
    }, 900);
    return () => {
      window.clearTimeout(timeout);
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selected?.baseUrl, selected?.apiKey]);

  if (!selected) return null;

  const runTest = async () => {
    setTest({ state: "testing" });
    const result = await testProviderConnection(selected);
    setTest({ state: "done", ...result });
  };

  const runValidation = async () => {
    setValidation("checking");
    try {
      setValidation(await validateProviderModel(selected));
    } catch {
      setValidation("error");
    }
  };

  const toggleSecure = async (next: boolean) => {
    const provider = selected;
    setSecureError(false);
    if (next) {
      const saved = await secretSet(provider.id, provider.apiKey);
      if (!saved) {
        setSecureError(true);
        return;
      }
    } else {
      await secretDelete(provider.id);
    }
    updateProvider(provider.id, { secure: next });
  };

  const statusIcon =
    status === "loading" ? (
      <CircleNotch className="size-3 animate-spin" />
    ) : status === "ready" ? (
      <CheckCircle weight="fill" className="size-3 text-emerald-600 dark:text-emerald-400" />
    ) : status === "error" ? (
      <WarningCircle weight="fill" className="size-3 text-amber-600 dark:text-amber-400" />
    ) : null;

  const statusText =
    status === "loading"
      ? t("providers.fetching")
      : status === "ready"
        ? t("providers.fetched", { count: selected.models.length })
        : status === "empty"
          ? t("providers.empty")
          : status === "error"
            ? t("providers.error")
            : t("providers.idle");

  const meta = PROVIDER_KEYS[selected.kind];
  const isDefault = defaultId === selected.id;
  const configured = providers.filter((provider) => provider.apiKey.trim()).length;

  return (
    <div className="space-y-4">
      <SettingsHero
        icon={<PlugsConnected weight="regular" className="size-5" />}
        title={t("settings.tab.providers")}
        description={t("settings.providers.desc")}
      >
        <span className="hidden text-[calc(10.5px*var(--font-scale))] text-muted-foreground sm:inline">
          {t("providers.configured", { count: configured })}
        </span>
      </SettingsHero>

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(210px,270px)_minmax(0,1fr)]">
        <div className="space-y-1.5">
          {providers.map((provider) => {
            const icon = PROVIDER_KEYS[provider.kind];
            const active = provider.id === selectedId;
            const host = provider.baseUrl.replace(/^https?:\/\//, "");
            return (
              <button
                key={provider.id}
                type="button"
                onClick={() => {
                  setSelectedId(provider.id);
                  setShowKey(false);
                }}
                aria-pressed={active}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl border p-2.5 text-start transition-all focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  active
                    ? "border-foreground/20 bg-card shadow-xs"
                    : "border-border/50 bg-card/25 hover:border-border hover:bg-card/60",
                )}
              >
                <span
                  className={cn(
                    "grid size-8 shrink-0 place-items-center rounded-lg border transition-colors",
                    active
                      ? "border-foreground/15 bg-foreground text-background"
                      : "border-border/60 bg-background text-muted-foreground",
                  )}
                >
                  {icon.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span
                      className={cn(
                        "truncate text-[calc(11.5px*var(--font-scale))] font-medium",
                        active ? "text-foreground" : "text-foreground/80",
                      )}
                    >
                      {isBuiltinProviderId(provider.id)
                        ? t(icon.label)
                        : provider.name || t(icon.label)}
                    </span>
                    {defaultId === provider.id ? (
                      <Star
                        weight="fill"
                        className="size-2.5 shrink-0 text-muted-foreground"
                      />
                    ) : null}
                  </span>
                  <span
                    dir="ltr"
                    className="mt-0.5 block truncate font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground/70"
                  >
                    {host || "—"}
                  </span>
                </span>
              </button>
            );
          })}

          <div ref={addMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowAddMenu((current) => !current)}
              aria-expanded={showAddMenu}
              aria-haspopup="menu"
              title={t("providers.addHint")}
              className="flex w-full items-center gap-2 rounded-xl border border-dashed border-border bg-card/20 p-2.5 text-start text-[calc(11.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-card/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border/60 bg-background">
                <Plus weight="bold" className="size-3.5" />
              </span>
              {t("providers.add")}
            </button>
            {showAddMenu ? (
              <div
                role="menu"
                className="absolute inset-x-0 top-full z-20 mt-1.5 overflow-hidden rounded-xl border border-border/70 bg-popover p-1 shadow-lg"
              >
                {(Object.keys(PROVIDER_KEYS) as ProviderKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    onClick={() => handleAddProvider(kind)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-[calc(11px*var(--font-scale))] text-foreground/85 transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <span className="grid size-6 shrink-0 place-items-center rounded-md border border-border/60 bg-background text-muted-foreground">
                      {PROVIDER_KEYS[kind].icon}
                    </span>
                    {t(PROVIDER_KEYS[kind].label)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div className="space-y-3.5 rounded-xl border border-border/60 bg-card/30 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border/60 bg-background text-foreground">
                {meta.icon}
              </span>
              <div className="min-w-0">
                <p className="truncate text-[calc(12.5px*var(--font-scale))] font-semibold">
                  {isBuiltinProviderId(selected.id)
                    ? t(meta.label)
                    : selected.name || t(meta.label)}
                </p>
                <p className="mt-0.5 truncate text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                  {selected.kind === "custom"
                    ? t("providers.customHint")
                    : t("providers.kindHint", {
                        name: PROVIDER_DEFAULTS[selected.kind].name,
                      })}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDefaultId(selected.id)}
              disabled={isDefault}
              className={cn(
                "flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[calc(10px*var(--font-scale))] font-medium transition-colors",
                isDefault
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Star weight={isDefault ? "fill" : "regular"} className="size-3" />
              {isDefault ? t("providers.isDefault") : t("providers.makeDefault")}
            </button>
            {!isBuiltinProviderId(selected.id) ? (
              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                title={t("providers.delete")}
                aria-label={t("providers.delete")}
                className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-card text-muted-foreground transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-500"
              >
                <Trash className="size-3" />
              </button>
            ) : null}
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2">
            <Field label={t("providers.name")}>
              <input
                value={selected.name}
                onChange={(event) =>
                  updateProvider(selected.id, { name: event.target.value })
                }
                aria-label={t("providers.name")}
                className={inputClass}
              />
            </Field>

            <Field label={t("providers.url")}>
              <input
                dir="ltr"
                value={selected.baseUrl}
                onChange={(event) =>
                  updateProvider(selected.id, { baseUrl: event.target.value })
                }
                placeholder={
                  PROVIDER_DEFAULTS[selected.kind].baseUrl ||
                  "https://api.openai.com/v1"
                }
                aria-label={t("providers.url")}
                spellCheck={false}
                autoComplete="off"
                className={cn(inputClass, "font-mono text-[calc(10.5px*var(--font-scale))]")}
              />
            </Field>
          </div>

          <Field label={t("providers.apiKey")}>
            <div className="relative">
              <input
                dir="ltr"
                type={showKey ? "text" : "password"}
                value={selected.apiKey}
                onChange={(event) =>
                  updateProvider(selected.id, { apiKey: event.target.value })
                }
                placeholder="sk-…"
                aria-label={t("providers.apiKey")}
                spellCheck={false}
                autoComplete="off"
                className={cn(inputClass, "pe-8 font-mono text-[calc(10.5px*var(--font-scale))]")}
              />
              <button
                type="button"
                onClick={() => setShowKey((current) => !current)}
                title={showKey ? t("providers.hideKey") : t("providers.showKey")}
                aria-label={showKey ? t("providers.hideKey") : t("providers.showKey")}
                className="absolute inset-y-0 end-0 grid w-8 place-items-center text-muted-foreground transition-colors hover:text-foreground"
              >
                {showKey ? <EyeSlash className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            </div>
          </Field>

          {isKiloEndpoint(selected) ? (
            <p className="text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/90">
              {t("providers.kiloAnonymous")}
            </p>
          ) : null}

          {selected.kind === "ollama" ? (
            <p className="text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/90">
              {t("providers.ollamaHint")}
            </p>
          ) : null}

          <ToggleRow
            checked={selected.secure}
            onChange={(next) => void toggleSecure(next)}
            label={t("providers.secure")}
            description={
              secureError
                ? t("providers.secureUnavailable")
                : secretsReady
                  ? t("providers.secureDesc")
                  : t("providers.secureUnavailable")
            }
          />

          <Field label={t("providers.model")}>
            <div className="flex gap-1.5">
              <input
                dir="ltr"
                list={`provider-models-${selected.id}`}
                value={selected.model}
                onChange={(event) => {
                  updateProvider(selected.id, { model: event.target.value });
                  setValidation("idle");
                }}
                placeholder={t("providers.modelPlaceholder")}
                aria-label={t("providers.model")}
                spellCheck={false}
                autoComplete="off"
                className={cn(inputClass, "font-mono text-[calc(10.5px*var(--font-scale))]")}
              />
              <button
                type="button"
                onClick={() => void runValidation()}
                disabled={!selected.model.trim() || validation === "checking"}
                title={t("providers.validate")}
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                {validation === "checking" ? (
                  <CircleNotch className="size-3 animate-spin" />
                ) : (
                  <SealCheck className="size-3" />
                )}
                {t("providers.validate")}
              </button>
            </div>
            <datalist id={`provider-models-${selected.id}`}>
              {selected.models.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>

            {selected.model.trim() && !modelLooksCompatible(selected) ? (
              <p className="mt-1 flex items-center gap-1.5 text-[calc(10px*var(--font-scale))] text-amber-600 dark:text-amber-400">
                <WarningCircle weight="fill" className="size-3 shrink-0" />
                {t("providers.modelMismatch", {
                  model: selected.model,
                  name: PROVIDER_DEFAULTS[selected.kind].name,
                })}
              </p>
            ) : null}

            {selected.models.length > 0 ? (
              <select
                value={selected.models.includes(selected.model) ? selected.model : ""}
                onChange={(event) => {
                  if (event.target.value) {
                    updateProvider(selected.id, { model: event.target.value });
                    setValidation("idle");
                  }
                }}
                aria-label={t("providers.pickModel")}
                className={cn(inputClass, "mt-1.5 font-mono text-[calc(10.5px*var(--font-scale))]")}
              >
                <option value="">{t("providers.pickModel")}</option>
                {selected.models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            ) : null}

            {validation !== "idle" ? (
              <p
                className={cn(
                  "mt-1 flex items-center gap-1.5 text-[calc(10px*var(--font-scale))]",
                  validation === "valid"
                    ? "text-emerald-600 dark:text-emerald-400"
                    : validation === "missing" || validation === "error"
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-muted-foreground",
                )}
              >
                {validation === "valid" ? (
                  <CheckCircle weight="fill" className="size-3" />
                ) : validation === "missing" || validation === "error" ? (
                  <WarningCircle weight="fill" className="size-3" />
                ) : null}
                {validation === "valid"
                  ? t("providers.modelValid")
                  : validation === "missing"
                    ? t("providers.modelMissing")
                    : validation === "error"
                      ? t("providers.modelError")
                      : validation === "checking"
                        ? t("providers.modelChecking")
                        : t("providers.modelUnknown")}
              </p>
            ) : null}
          </Field>

          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground">
                <Key className="size-3" />
                {t("providers.headers")}
              </span>
              <PrimaryButton
                onClick={() =>
                  updateProvider(selected.id, {
                    headers: [...selected.headers, { name: "", value: "" }],
                  })
                }
              >
                <Plus className="size-3" />
                {t("providers.addHeader")}
              </PrimaryButton>
            </div>
            {selected.headers.length === 0 ? (
              <p className="mt-1.5 text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
                {t("providers.headersHint")}
              </p>
            ) : (
              <div className="mt-2 space-y-1.5">
                {selected.headers.map((header, index) => (
                  <div key={index} className="flex items-center gap-1.5">
                    <input
                      dir="ltr"
                      value={header.name}
                      onChange={(event) =>
                        updateProvider(selected.id, {
                          headers: selected.headers.map((entry, position) =>
                            position === index
                              ? { ...entry, name: event.target.value }
                              : entry,
                          ),
                        })
                      }
                      placeholder="X-Header"
                      aria-label={t("providers.headers")}
                      className={cn(inputClass, "h-7 font-mono text-[calc(10px*var(--font-scale))]")}
                    />
                    <input
                      dir="ltr"
                      value={header.value}
                      onChange={(event) =>
                        updateProvider(selected.id, {
                          headers: selected.headers.map((entry, position) =>
                            position === index
                              ? { ...entry, value: event.target.value }
                              : entry,
                          ),
                        })
                      }
                      placeholder="value"
                      aria-label={t("providers.headers")}
                      className={cn(inputClass, "h-7 font-mono text-[calc(10px*var(--font-scale))]")}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        updateProvider(selected.id, {
                          headers: selected.headers.filter(
                            (_, position) => position !== index,
                          ),
                        })
                      }
                      title={t("providers.removeHeader")}
                      aria-label={t("providers.removeHeader")}
                      className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                    >
                      <Trash className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5 text-[calc(10.5px*var(--font-scale))]",
                status === "error"
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-muted-foreground",
              )}
            >
              {statusIcon}
              <span className="truncate">{statusText}</span>
            </span>

            <div className="flex items-center gap-1.5">
              <PrimaryButton
                onClick={() => void runTest()}
                disabled={test.state === "testing"}
                className="h-8 px-2.5"
              >
                {test.state === "testing" ? (
                  <CircleNotch className="size-3 animate-spin" />
                ) : (
                  <LockKey className="size-3" />
                )}
                {t("providers.test")}
              </PrimaryButton>
              <PrimaryButton
                onClick={() => void runFetch()}
                disabled={status === "loading"}
                className="h-8 px-2.5"
              >
                <ArrowsClockwise
                  className={cn("size-3", status === "loading" && "animate-spin")}
                />
                {t("providers.fetch")}
              </PrimaryButton>
            </div>
          </div>

          {fetchError && status === "error" ? (
            <p className="break-words font-mono text-[calc(9.5px*var(--font-scale))] leading-4 text-amber-700/90 dark:text-amber-300/90">
              {fetchError}
            </p>
          ) : null}

          {test.state === "done" ? (
            <p
              className={cn(
                "flex items-center gap-1.5 text-[calc(10px*var(--font-scale))]",
                test.ok
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-amber-600 dark:text-amber-400",
              )}
            >
              {test.ok ? (
                <CheckCircle weight="fill" className="size-3" />
              ) : (
                <WarningCircle weight="fill" className="size-3" />
              )}
              {test.ok
                ? t("providers.testOk", {
                    latency: test.latency,
                    count: test.models,
                  })
                : t("providers.testFail", {
                    error: test.error ?? "unknown",
                  })}
            </p>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title={t("providers.deleteTitle")}
        description={t("providers.deleteDesc", { name: selected.name })}
        confirmLabel={t("providers.delete")}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          const fallback =
            providers.find((entry) => entry.id !== selected.id) ?? providers[0];
          removeProvider(selected.id);
          if (fallback) setSelectedId(fallback.id);
          setDeleteOpen(false);
        }}
      />
    </div>
  );
}
