import { useEffect, useRef, useState } from "react";
import {
  ArrowSquareOut,
  CaretDown,
  CheckCircle,
  CircleNotch,
  Cube,
  FolderPlus,
  Lightning,
  PencilSimple,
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
  Field,
  PrimaryButton,
  SettingsSection,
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

export function McpSkillsSettings({ workspacePath }: { workspacePath: string }) {
  const { t } = useI18n();
  const { servers, hydrated, addServer, updateServer, removeServer } =
    useMcpServers();
  const { skills, loading, error, refresh, roots, addRoot, removeRoot } =
    useSkills(workspacePath);

  const [probes, setProbes] = useState<Record<string, McpProbeResult>>({});
  const [probing, setProbing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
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

  return (
    <div className="space-y-3">
      <SettingsSection
        icon={<PlugsConnected className="size-4" />}
        title={t("mcp.title")}
        description={t("mcp.description")}
        aside={
          <div className="flex items-center gap-1.5">
            <PrimaryButton onClick={() => addServer()}>
              <Plus className="size-3" />
              {t("mcp.add")}
            </PrimaryButton>
            <PrimaryButton
              onClick={() => void runProbe()}
              disabled={probing || servers.length === 0}
            >
              {probing ? (
                <CircleNotch className="size-3 animate-spin" />
              ) : (
                <Lightning className="size-3" />
              )}
              {t("mcp.testAll")}
            </PrimaryButton>
          </div>
        }
      >
        {servers.length === 0 ? (
          <div className="rounded-md border border-dashed border-border/80 bg-card/50 px-3 py-6 text-center">
            <Plug className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-1.5 text-[calc(11px*var(--font-scale))] font-medium">{t("mcp.empty")}</p>
            <p className="mt-0.5 text-[calc(10px*var(--font-scale))] text-muted-foreground">
              {t("mcp.emptyHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {servers.map((server) => {
              const probe = probes[server.name];
              const state = server.enabled ? probeState(probe) : ("idle" as const);
              const key = server.enabled ? statusKey(probe) : ("mcp.status.idle" as const);
              const open = editing === server.id;
              return (
                <div
                  key={server.id}
                  className="rounded-md border border-border/70 bg-card"
                >
                  <div className="flex items-center gap-2 px-2.5 py-1.5">
                    <span
                      aria-hidden="true"
                      title={t(key)}
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        state === "connected"
                          ? "bg-emerald-500"
                          : state === "error"
                            ? "bg-rose-500"
                            : "bg-muted-foreground/40",
                      )}
                    />
                    <button
                      type="button"
                      onClick={() => setEditing(open ? null : server.id)}
                      className="min-w-0 flex-1 text-start"
                    >
                      <span className="block truncate text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
                        {server.name}
                      </span>
                      <span
                        dir="ltr"
                        className="block truncate font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70"
                      >
                        {server.transport === "sse"
                          ? server.url || "—"
                          : [server.command, server.args]
                              .filter(Boolean)
                              .join(" ") || "—"}
                      </span>
                    </button>
                    <span
                      className={cn(
                        "hidden shrink-0 text-[calc(9.5px*var(--font-scale))] sm:inline",
                        state === "connected"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : state === "error"
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-muted-foreground/70",
                      )}
                    >
                      {t(key)}
                    </span>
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
                      className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {open ? (
                        <CaretDown weight="bold" className="size-3" />
                      ) : (
                        <PencilSimple className="size-3" />
                      )}
                    </button>
                  </div>

                  <Collapse open={open}>
                    <div className="space-y-2 border-t border-border/60 px-2.5 py-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Field label={t("mcp.name")}>
                          <input
                            value={server.name}
                            onChange={(event) =>
                              updateServer(server.id, {
                                name: event.target.value,
                              })
                            }
                            aria-label={t("mcp.name")}
                            className={cn(inputClass, "h-7 text-[calc(11px*var(--font-scale))]")}
                          />
                        </Field>
                        <Field label={t("mcp.transport")}>
                          <select
                            value={server.transport}
                            onChange={(event) =>
                              updateServer(server.id, {
                                transport:
                                  event.target.value === "sse" ? "sse" : "stdio",
                              })
                            }
                            aria-label={t("mcp.transport")}
                            className={cn(inputClass, "h-7 text-[calc(10.5px*var(--font-scale))]")}
                          >
                            <option value="stdio">stdio</option>
                            <option value="sse">SSE / HTTP</option>
                          </select>
                        </Field>
                      </div>

                      {server.transport === "sse" ? (
                        <Field label={t("mcp.url")}>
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
                              "h-7 font-mono text-[calc(10px*var(--font-scale))]",
                            )}
                          />
                        </Field>
                      ) : (
                        <div className="grid gap-2 sm:grid-cols-2">
                          <Field label={t("mcp.command")}>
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
                                "h-7 font-mono text-[calc(10px*var(--font-scale))]",
                              )}
                            />
                          </Field>
                          <Field label={t("mcp.args")}>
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
                                "h-7 font-mono text-[calc(10px*var(--font-scale))]",
                              )}
                            />
                          </Field>
                        </div>
                      )}

                      <Field label={t("mcp.env")}>
                        <textarea
                          key={`env-${server.id}-${Object.keys(server.env).length}`}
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
                            "min-h-12 resize-y font-mono text-[calc(10px*var(--font-scale))]",
                          )}
                        />
                        <p className="mt-1 text-[calc(9px*var(--font-scale))] text-muted-foreground/80">
                          {t("mcp.envHint")}
                        </p>
                      </Field>

                      <div className="flex items-center gap-1.5">
                        <PrimaryButton
                          onClick={() => void runProbe(server)}
                          disabled={probing}
                        >
                          {probing ? (
                            <CircleNotch className="size-3 animate-spin" />
                          ) : (
                            <Lightning className="size-3" />
                          )}
                          {t("mcp.test")}
                        </PrimaryButton>
                        <button
                          type="button"
                          onClick={() => removeServer(server.id)}
                          title={t("mcp.remove")}
                          aria-label={t("mcp.remove")}
                          className="ms-auto grid size-7 shrink-0 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-600"
                        >
                          <Trash className="size-3" />
                        </button>
                      </div>

                      {probe ? (
                        <div className="border-t border-border/60 pt-2">
                          <p
                            className={cn(
                              "flex items-center gap-1.5 text-[calc(10px*var(--font-scale))]",
                              probe.status === "connected"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-amber-600 dark:text-amber-400",
                            )}
                          >
                            {probe.status === "connected" ? (
                              <CheckCircle weight="fill" className="size-3" />
                            ) : (
                              <WarningCircle weight="fill" className="size-3" />
                            )}
                            {probe.status === "connected"
                              ? t("mcp.connected", { count: probe.tools.length })
                              : probe.error === "desktop-only"
                                ? t("mcp.desktopOnly")
                                : t("mcp.failed", {
                                    error: probe.error ?? "unknown",
                                  })}
                          </p>
                          {probe.tools.length > 0 ? (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {probe.tools.map((tool) => (
                                <span
                                  key={tool.name}
                                  title={tool.description}
                                  className="rounded border border-border/80 bg-background px-1.5 py-0.5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
                                >
                                  {tool.name}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </Collapse>
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        icon={<Cube className="size-4" />}
        title={t("mcp.skills")}
        description={t("mcp.skillsDesc")}
        aside={
          <PrimaryButton onClick={() => void refresh()} disabled={loading}>
            {loading ? (
              <CircleNotch className="size-3 animate-spin" />
            ) : (
              <Cube className="size-3" />
            )}
            {t("mcp.rescan")}
          </PrimaryButton>
        }
      >
        <div className="flex items-end gap-1.5">
          <Field label={t("mcp.addFolder")}>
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
              className={cn(inputClass, "h-7 font-mono text-[calc(10px*var(--font-scale))]")}
            />
          </Field>
          <PrimaryButton
            onClick={() => {
              addRoot(rootInput);
              setRootInput("");
            }}
          >
            <FolderPlus className="size-3" />
            {t("mcp.addFolderAction")}
          </PrimaryButton>
        </div>

        {roots.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {roots.map((root) => (
              <span
                key={root}
                className="flex items-center gap-1 rounded border border-border/80 bg-background px-1.5 py-0.5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
              >
                {root}
                <button
                  type="button"
                  onClick={() => removeRoot(root)}
                  aria-label={t("mcp.removeFolder")}
                  className="text-muted-foreground/70 transition-colors hover:text-foreground"
                >
                  <Trash className="size-2.5" />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div className="mt-3">
          {error === "desktop-only" ? (
            <p className="rounded-md border border-border/70 bg-card px-3 py-2 text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
              {t("mcp.desktopOnly")}
            </p>
          ) : error ? (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[calc(10.5px*var(--font-scale))] text-amber-700 dark:text-amber-400">
              {error}
            </p>
          ) : skills.length === 0 ? (
            <p className="rounded-md border border-dashed border-border/80 bg-card/50 px-3 py-4 text-center text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
              {loading ? t("mcp.scanning") : t("mcp.noSkills")}
            </p>
          ) : (
            <div className="space-y-1.5">
              {skills.map((skill) => {
                const enabled = !disabled.includes(skill.name);
                return (
                  <div
                    key={`${skill.source}:${skill.path}`}
                    className="flex items-start gap-2 rounded-md border border-border/70 bg-card px-2.5 py-2"
                  >
                    <Toggle
                      checked={enabled}
                      onChange={(next) => toggleSkill(skill.name, next)}
                      label={skill.name}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">
                          {skill.name}
                        </span>
                        <span className="shrink-0 rounded border border-border px-1 font-mono text-[calc(9px*var(--font-scale))] uppercase text-muted-foreground">
                          {skill.source === "builtin"
                            ? t("mcp.builtin")
                            : skill.source}
                        </span>
                      </div>
                      {skill.description ? (
                        <p className="mt-0.5 line-clamp-2 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground">
                          {skill.description}
                        </p>
                      ) : null}
                      <p
                        dir="ltr"
                        className="mt-0.5 truncate font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground/70"
                      >
                        {skill.path}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void openPath(skill.path).catch(() => {})}
                      title={t("mcp.openSkill")}
                      aria-label={t("mcp.openSkill")}
                      className="grid size-6 shrink-0 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <ArrowSquareOut className="size-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SettingsSection>
    </div>
  );
}
