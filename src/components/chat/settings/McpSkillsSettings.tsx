import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowSquareOut,
  CaretDown,
  CheckCircle,
  CircleNotch,
  Cube,
  FolderPlus,
  Lightning,
  Plug,
  PlugsConnected,
  Plus,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react";
import { openPath } from "@tauri-apps/plugin-opener";
import { useI18n } from "@/lib/i18n";
import {
  probeMcpServers,
  useMcpServers,
  useSkills,
  type McpProbeResult,
  type McpServer,
} from "@/lib/mcp";
import {
  PrimaryButton,
  Toggle,
  inputClass,
} from "@/components/chat/settings/controls";
import { Collapse } from "@/components/ui/collapse";
import { cn } from "@/lib/utils";

const DISABLED_SKILLS_KEY = "cersei-disabled-skills";

function envLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

/** `KEY=value` per line; blank lines and `#` comments are ignored. */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    env[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return env;
}

function loadDisabledSkills(): string[] {
  try {
    const raw = window.localStorage.getItem(DISABLED_SKILLS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function probeState(result: McpProbeResult | undefined) {
  if (!result || result.error === "desktop-only") return "idle" as const;
  return result.status === "connected"
    ? ("connected" as const)
    : ("error" as const);
}

function statusKey(result: McpProbeResult | undefined) {
  const state = probeState(result);
  return state === "connected"
    ? ("mcp.status.connected" as const)
    : state === "error"
      ? ("mcp.status.error" as const)
      : ("mcp.status.idle" as const);
}

function statusTone(state: "connected" | "error" | "idle") {
  return state === "connected"
    ? "border-emerald-500/25 bg-emerald-500/[0.07] text-emerald-700 dark:text-emerald-400"
    : state === "error"
      ? "border-rose-500/25 bg-rose-500/[0.07] text-rose-700 dark:text-rose-400"
      : "border-border/60 bg-muted/40 text-muted-foreground";
}

function dotTone(state: "connected" | "error" | "idle") {
  return state === "connected"
    ? "bg-emerald-500"
    : state === "error"
      ? "bg-rose-500"
      : "bg-muted-foreground/40";
}

function McpField({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <span className="mb-1 block text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground">
        {label}
      </span>
      {children}
      {hint ? (
        <span className="mt-1 block text-[calc(9.5px*var(--font-scale))] leading-4 text-muted-foreground/70">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "ok" | "off";
}) {
  return (
    <div className="rounded-xl border border-border/60 bg-card/25 px-3 py-2">
      <p className="truncate text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
        {label}
      </p>
      <p
        className={cn(
          "mt-0.5 text-[calc(14px*var(--font-scale))] font-semibold leading-5 tabular-nums",
          tone === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-foreground",
        )}
      >
        {value}
      </p>
    </div>
  );
}

export function McpSkillsSettings({ workspacePath }: { workspacePath: string }) {
  const { t } = useI18n();
  const { servers, hydrated, addServer, updateServer, removeServer } =
    useMcpServers();
  const { skills, loading, error, refresh, roots, addRoot, removeRoot } =
    useSkills(workspacePath);

  const [probes, setProbes] = useState<Record<string, McpProbeResult>>({});
  const [probing, setProbing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [pane, setPane] = useState<"servers" | "skills">("servers");
  const [rootInput, setRootInput] = useState("");
  const [disabled, setDisabled] = useState<string[]>(loadDisabledSkills);

  useEffect(() => {
    try {
      window.localStorage.setItem(DISABLED_SKILLS_KEY, JSON.stringify(disabled));
    } catch {
      /* ignore */
    }
  }, [disabled]);

  const applyProbes = (results: McpProbeResult[]) => {
    setProbes((current) => {
      const next = { ...current };
      for (const result of results) next[result.server] = result;
      return next;
    });
  };

  const runProbe = async (target?: McpServer) => {
    setProbing(true);
    const list = target ? [target] : servers;
    applyProbes(await probeMcpServers(list));
    setProbing(false);
  };

  // Probe enabled servers once after the store hydrates, so every row shows a
  // real green/red dot without the user pressing "Test all".
  const autoProbed = useRef(false);
  useEffect(() => {
    if (!hydrated || autoProbed.current) return;
    const enabled = servers.filter((server) => server.enabled);
    if (enabled.length === 0) return;
    autoProbed.current = true;
    void probeMcpServers(enabled).then(applyProbes);
  }, [hydrated, servers]);

  const toggleSkill = (name: string, enabled: boolean) => {
    setDisabled((current) =>
      enabled
        ? current.filter((entry) => entry !== name)
        : current.includes(name)
          ? current
          : [...current, name],
    );
  };

  const enabledServers = servers.filter((server) => server.enabled).length;
  const connectedServers = servers.filter(
    (server) => server.enabled && probes[server.name]?.status === "connected",
  ).length;
  const discoveredTools = servers.reduce((total, server) => {
    const probe = probes[server.name];
    return total + (probe?.status === "connected" ? probe.tools.length : 0);
  }, 0);
  const activeSkills = skills.filter(
    (skill) => !disabled.includes(skill.name),
  ).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border/60 bg-card/60 text-foreground shadow-xs">
            <PlugsConnected className="size-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-[calc(14px*var(--font-scale))] font-semibold leading-5 tracking-tight">
              {t("mcp.title")}
            </h3>
            <p className="mt-0.5 max-w-prose text-[calc(11px*var(--font-scale))] leading-5 text-muted-foreground">
              {t("mcp.description")}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void runProbe()}
            disabled={probing || servers.length === 0}
            className="flex h-8 items-center gap-1.5 rounded-lg border border-border/60 bg-card/40 px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            {probing ? (
              <CircleNotch className="size-3 animate-spin" />
            ) : (
              <Lightning className="size-3" />
            )}
            {t("mcp.testAll")}
          </button>
          <button
            type="button"
            onClick={() => addServer()}
            className="flex h-8 items-center gap-1.5 rounded-lg border border-foreground/20 bg-foreground px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium text-background transition-opacity hover:opacity-90"
          >
            <Plus weight="bold" className="size-3" />
            {t("mcp.add")}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat
          label={t("mcp.stat.servers")}
          value={`${enabledServers}/${servers.length}`}
        />
        <Stat
          label={t("mcp.stat.connected")}
          value={connectedServers}
          tone={connectedServers > 0 ? "ok" : "off"}
        />
        <Stat label={t("mcp.stat.tools")} value={discoveredTools} />
        <Stat
          label={t("mcp.stat.skills")}
          value={`${activeSkills}/${skills.length}`}
        />
      </div>

      <div className="flex w-full items-center gap-1 rounded-xl border border-border/60 bg-muted/30 p-1 sm:w-fit">
        {(
          [
            { id: "servers" as const, label: t("mcp.tab.servers"), count: servers.length },
            { id: "skills" as const, label: t("mcp.tab.skills"), count: skills.length },
          ]
        ).map((entry) => {
          const active = pane === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              aria-pressed={active}
              onClick={() => setPane(entry.id)}
              className={cn(
                "flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-[calc(11px*var(--font-scale))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring sm:flex-none",
                active
                  ? "border border-border/60 bg-background text-foreground shadow-xs"
                  : "border border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {entry.label}
              <span
                className={cn(
                  "rounded-full px-1.5 py-px text-[calc(9px*var(--font-scale))] tabular-nums",
                  active
                    ? "bg-foreground/10 text-foreground"
                    : "bg-foreground/[0.04] text-muted-foreground",
                )}
              >
                {entry.count}
              </span>
            </button>
          );
        })}
      </div>

      {pane === "servers" ? (
        servers.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 bg-card/20 px-4 py-10 text-center">
            <span className="grid size-10 place-items-center rounded-xl bg-foreground/[0.05] text-muted-foreground">
              <Plug className="size-5" />
            </span>
            <p className="mt-2.5 text-[calc(12px*var(--font-scale))] font-medium">
              {t("mcp.empty")}
            </p>
            <p className="mt-0.5 max-w-sm text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
              {t("mcp.emptyHint")}
            </p>
            <button
              type="button"
              onClick={() => addServer()}
              className="mt-3 flex h-8 items-center gap-1.5 rounded-lg border border-foreground/20 bg-foreground px-3 text-[calc(10.5px*var(--font-scale))] font-medium text-background transition-opacity hover:opacity-90"
            >
              <Plus weight="bold" className="size-3" />
              {t("mcp.add")}
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {servers.map((server) => {
              const probe = probes[server.name];
              const state = server.enabled ? probeState(probe) : ("idle" as const);
              const key = server.enabled
                ? statusKey(probe)
                : ("mcp.status.idle" as const);
              const open = editing === server.id;
              const endpoint =
                server.transport === "sse"
                  ? server.url || "—"
                  : [server.command, server.args].filter(Boolean).join(" ") ||
                    "—";
              const envCount = Object.keys(server.env).length;
              return (
                <div
                  key={server.id}
                  className={cn(
                    "overflow-hidden rounded-xl border transition-colors",
                    open
                      ? "border-foreground/15 bg-card/60"
                      : "border-border/60 bg-card/25 hover:border-border/80",
                  )}
                >
                  <div className="flex items-center gap-3 p-3">
                    <span
                      className={cn(
                        "grid size-9 shrink-0 place-items-center rounded-lg border bg-background",
                        state === "connected"
                          ? "border-emerald-500/25 text-emerald-600 dark:text-emerald-400"
                          : state === "error"
                            ? "border-rose-500/25 text-rose-600 dark:text-rose-400"
                            : "border-border/60 text-muted-foreground",
                      )}
                    >
                      <Plug className="size-4" />
                    </span>

                    <button
                      type="button"
                      onClick={() => setEditing(open ? null : server.id)}
                      className="min-w-0 flex-1 text-start"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[calc(12px*var(--font-scale))] font-medium text-foreground">
                          {server.name}
                        </span>
                        <span
                          dir="ltr"
                          className="shrink-0 rounded-md border border-border/60 bg-background px-1.5 py-px font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground"
                        >
                          {server.transport === "sse" ? "SSE" : "stdio"}
                        </span>
                        {!server.enabled ? (
                          <span className="shrink-0 rounded-md bg-muted px-1.5 py-px text-[calc(8.5px*var(--font-scale))] text-muted-foreground">
                            {t("mcp.disabled")}
                          </span>
                        ) : null}
                      </span>
                      <span
                        dir="ltr"
                        className="mt-0.5 block truncate font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground/70"
                      >
                        {endpoint}
                      </span>
                    </button>

                    <span
                      className={cn(
                        "hidden shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[calc(9px*var(--font-scale))] font-medium sm:flex",
                        statusTone(state),
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn("size-1.5 rounded-full", dotTone(state))}
                      />
                      {t(key)}
                    </span>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Toggle
                        checked={server.enabled}
                        onChange={(enabled) =>
                          updateServer(server.id, { enabled })
                        }
                        label={t("mcp.enabled")}
                      />
                      <button
                        type="button"
                        onClick={() => setEditing(open ? null : server.id)}
                        title={open ? t("mcp.collapse") : t("mcp.edit")}
                        aria-label={open ? t("mcp.collapse") : t("mcp.edit")}
                        aria-expanded={open}
                        className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <CaretDown
                          weight="bold"
                          className={cn(
                            "size-3 transition-transform",
                            open && "rotate-180",
                          )}
                        />
                      </button>
                    </div>
                  </div>

                  <Collapse open={open}>
                    <div className="space-y-3 border-t border-border/60 bg-background/40 p-3">
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <McpField label={t("mcp.name")}>
                          <input
                            value={server.name}
                            onChange={(event) =>
                              updateServer(server.id, {
                                name: event.target.value,
                              })
                            }
                            aria-label={t("mcp.name")}
                            className={cn(inputClass, "h-8")}
                          />
                        </McpField>
                        <McpField label={t("mcp.transport")}>
                          <div
                            role="group"
                            aria-label={t("mcp.transport")}
                            className="flex h-8 items-center gap-0.5 rounded-md border border-border bg-card p-0.5"
                          >
                            {(
                              [
                                { id: "stdio" as const, label: "stdio" },
                                { id: "sse" as const, label: "SSE / HTTP" },
                              ]
                            ).map((option) => (
                              <button
                                key={option.id}
                                type="button"
                                aria-pressed={server.transport === option.id}
                                onClick={() =>
                                  updateServer(server.id, {
                                    transport: option.id,
                                  })
                                }
                                className={cn(
                                  "h-6 flex-1 rounded-[5px] text-[calc(10px*var(--font-scale))] font-medium transition-colors",
                                  server.transport === option.id
                                    ? "bg-foreground text-background"
                                    : "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                        </McpField>
                      </div>

                      {server.transport === "sse" ? (
                        <McpField label={t("mcp.url")}>
                          <input
                            dir="ltr"
                            value={server.url}
                            onChange={(event) =>
                              updateServer(server.id, {
                                url: event.target.value,
                              })
                            }
                            placeholder="http://localhost:3000/sse"
                            aria-label={t("mcp.url")}
                            className={cn(
                              inputClass,
                              "h-8 font-mono text-[calc(10px*var(--font-scale))]",
                            )}
                          />
                        </McpField>
                      ) : (
                        <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
                          <McpField label={t("mcp.command")}>
                            <input
                              dir="ltr"
                              value={server.command}
                              onChange={(event) =>
                                updateServer(server.id, {
                                  command: event.target.value,
                                })
                              }
                              placeholder="npx"
                              aria-label={t("mcp.command")}
                              className={cn(
                                inputClass,
                                "h-8 font-mono text-[calc(10px*var(--font-scale))]",
                              )}
                            />
                          </McpField>
                          <McpField label={t("mcp.args")}>
                            <input
                              dir="ltr"
                              value={server.args}
                              onChange={(event) =>
                                updateServer(server.id, {
                                  args: event.target.value,
                                })
                              }
                              placeholder="-y @modelcontextprotocol/server-filesystem ."
                              aria-label={t("mcp.args")}
                              className={cn(
                                inputClass,
                                "h-8 font-mono text-[calc(10px*var(--font-scale))]",
                              )}
                            />
                          </McpField>
                        </div>
                      )}

                      <McpField label={t("mcp.env")} hint={t("mcp.envHint")}>
                        <textarea
                          key={`env-${server.id}-${envCount}`}
                          dir="ltr"
                          rows={2}
                          defaultValue={envLines(server.env)}
                          onBlur={(event) =>
                            updateServer(server.id, {
                              env: parseEnv(event.target.value),
                            })
                          }
                          placeholder={"API_KEY=…\nLOG_LEVEL=info"}
                          aria-label={t("mcp.env")}
                          spellCheck={false}
                          className={cn(
                            inputClass,
                            "h-auto min-h-14 py-1.5 font-mono leading-5 text-[calc(10px*var(--font-scale))]",
                          )}
                        />
                      </McpField>

                      <div className="flex flex-wrap items-center gap-2">
                        <PrimaryButton
                          onClick={() => void runProbe(server)}
                          disabled={probing}
                          className="h-7"
                        >
                          {probing ? (
                            <CircleNotch className="size-3 animate-spin" />
                          ) : (
                            <Lightning className="size-3" />
                          )}
                          {t("mcp.test")}
                        </PrimaryButton>
                        {envCount > 0 ? (
                          <span className="text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                            {t("mcp.envCount", { count: envCount })}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => removeServer(server.id)}
                          title={t("mcp.remove")}
                          aria-label={t("mcp.remove")}
                          className="ms-auto flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                        >
                          <Trash className="size-3" />
                          {t("mcp.remove")}
                        </button>
                      </div>

                      {probe ? (
                        <div className="rounded-lg border border-border/60 bg-card/50 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p
                              className={cn(
                                "flex min-w-0 items-center gap-1.5 text-[calc(10px*var(--font-scale))] font-medium",
                                probe.status === "connected"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-amber-600 dark:text-amber-400",
                              )}
                            >
                              {probe.status === "connected" ? (
                                <CheckCircle weight="fill" className="size-3 shrink-0" />
                              ) : (
                                <WarningCircle weight="fill" className="size-3 shrink-0" />
                              )}
                              <span className="min-w-0 truncate">
                                {probe.status === "connected"
                                  ? t("mcp.connected", {
                                      count: probe.tools.length,
                                    })
                                  : probe.error === "desktop-only"
                                    ? t("mcp.desktopOnly")
                                    : t("mcp.failed", {
                                        error: probe.error ?? "unknown",
                                      })}
                              </span>
                            </p>
                            {probe.tools.length > 0 ? (
                              <span className="rounded-full bg-muted px-1.5 py-px font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
                                {probe.tools.length}
                              </span>
                            ) : null}
                          </div>

                          {probe.tools.length > 0 ? (
                            <>
                              <p className="mt-2 text-[calc(9px*var(--font-scale))] font-medium text-muted-foreground/70">
                                {t("mcp.tools")}
                              </p>
                              <div className="mt-1 grid gap-1 sm:grid-cols-2">
                                {probe.tools.map((tool) => (
                                  <div
                                    key={tool.name}
                                    title={tool.description}
                                    className="flex min-w-0 items-center gap-2 rounded-md border border-border/50 bg-background/70 px-2 py-1"
                                  >
                                    <span className="size-1 shrink-0 rounded-full bg-emerald-500/70" />
                                    <span
                                      dir="ltr"
                                      className="truncate font-mono text-[calc(9.5px*var(--font-scale))] text-foreground/85"
                                    >
                                      {tool.name}
                                    </span>
                                    {tool.description ? (
                                      <span className="ms-auto hidden min-w-0 max-w-[55%] truncate text-[calc(9px*var(--font-scale))] text-muted-foreground/60 sm:block">
                                        {tool.description}
                                      </span>
                                    ) : null}
                                  </div>
                                ))}
                              </div>
                            </>
                          ) : (
                            <p className="mt-1.5 text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
                              {t("mcp.noTools")}
                            </p>
                          )}
                        </div>
                      ) : null}
                    </div>
                  </Collapse>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="rounded-xl border border-border/60 bg-card/25 p-3">
            <div className="flex flex-wrap items-end gap-2">
              <McpField
                label={t("mcp.addFolder")}
                className="min-w-48 flex-1"
              >
                <input
                  dir="ltr"
                  value={rootInput}
                  onChange={(event) => setRootInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    addRoot(rootInput);
                    setRootInput("");
                  }}
                  placeholder="~/.claude/skills"
                  className={cn(
                    inputClass,
                    "h-8 font-mono text-[calc(10px*var(--font-scale))]",
                  )}
                />
              </McpField>
              <button
                type="button"
                onClick={() => {
                  addRoot(rootInput);
                  setRootInput("");
                }}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-border/60 bg-card/60 px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium text-foreground transition-colors hover:bg-muted/60"
              >
                <FolderPlus className="size-3.5" />
                {t("mcp.addFolderAction")}
              </button>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading}
                title={t("mcp.rescan")}
                aria-label={t("mcp.rescan")}
                className="grid size-8 place-items-center rounded-lg border border-border/60 bg-card/40 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                {loading ? (
                  <CircleNotch className="size-3.5 animate-spin" />
                ) : (
                  <Cube className="size-3.5" />
                )}
              </button>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[calc(9px*var(--font-scale))] font-medium text-muted-foreground/70">
                {roots.length > 0 ? t("mcp.skillFolders") : null}
              </span>
              {roots.length > 0 ? (
                roots.map((root) => (
                  <span
                    key={root}
                    dir="ltr"
                    className="flex items-center gap-1 rounded-md border border-border/50 bg-background/70 px-1.5 py-0.5 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground"
                  >
                    {root}
                    <button
                      type="button"
                      onClick={() => removeRoot(root)}
                      aria-label={t("mcp.removeFolder")}
                      className="text-muted-foreground/60 transition-colors hover:text-rose-500"
                    >
                      <Trash className="size-2.5" />
                    </button>
                  </span>
                ))
              ) : (
                <span className="text-[calc(9.5px*var(--font-scale))] text-muted-foreground/70">
                  {t("mcp.noFolders")}
                </span>
              )}
            </div>
          </div>

          {error === "desktop-only" ? (
            <p className="rounded-xl border border-border/60 bg-card/30 px-3 py-2.5 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
              {t("mcp.desktopOnly")}
            </p>
          ) : error ? (
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[calc(10.5px*var(--font-scale))] text-amber-700 dark:text-amber-400">
              {error}
            </p>
          ) : skills.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 bg-card/20 px-4 py-10 text-center">
              <span className="grid size-10 place-items-center rounded-xl bg-foreground/[0.05] text-muted-foreground">
                <Cube className="size-5" />
              </span>
              <p className="mt-2.5 max-w-sm text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
                {loading ? t("mcp.scanning") : t("mcp.noSkills")}
              </p>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading}
                className="mt-3 flex h-8 items-center gap-1.5 rounded-lg border border-border/60 bg-card/60 px-2.5 text-[calc(10.5px*var(--font-scale))] font-medium text-foreground transition-colors hover:bg-muted/60 disabled:pointer-events-none disabled:opacity-50"
              >
                {loading ? (
                  <CircleNotch className="size-3 animate-spin" />
                ) : (
                  <Cube className="size-3.5" />
                )}
                {t("mcp.rescan")}
              </button>
            </div>
          ) : (
            <div className="grid gap-2 md:grid-cols-2">
              {skills.map((skill) => {
                const enabled = !disabled.includes(skill.name);
                return (
                  <div
                    key={`${skill.source}:${skill.path}`}
                    className="flex items-start gap-2.5 rounded-xl border border-border/60 bg-card/25 p-3 transition-colors hover:border-border/80 hover:bg-card/40"
                  >
                    <Toggle
                      checked={enabled}
                      onChange={(next) => toggleSkill(skill.name, next)}
                      label={skill.name}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
                          {skill.name}
                        </span>
                        <span className="shrink-0 rounded-md border border-border/60 bg-background px-1.5 py-px text-[calc(8.5px*var(--font-scale))] font-medium text-muted-foreground">
                          {skill.source === "builtin"
                            ? t("mcp.builtin")
                            : skill.source}
                        </span>
                      </div>
                      {skill.description ? (
                        <p className="mt-1 line-clamp-2 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground">
                          {skill.description}
                        </p>
                      ) : null}
                      <p
                        dir="ltr"
                        className="mt-1 truncate font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/60"
                      >
                        {skill.path}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void openPath(skill.path).catch(() => {})}
                      title={t("mcp.openSkill")}
                      aria-label={t("mcp.openSkill")}
                      className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                    >
                      <ArrowSquareOut className="size-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
