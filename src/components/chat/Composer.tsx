import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ArrowUp,
  Cpu,
  FileCode,
  ListChecks,
  Plus,
  Stop,
  X,
} from "@phosphor-icons/react";
import { agents, findAgent, models } from "@/lib/chat-data";
import type { AgentAttachment } from "@/lib/agent";
import { readDraft, writeDraft } from "@/lib/session-layout";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SelectMenu } from "@/components/ui/select-menu";
import {
  GROUP_ORDER,
  QuickMenu,
  type QuickGroup,
  type QuickItem,
  type QuickRow,
} from "@/components/chat/QuickMenu";

type Attachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Base64 bytes kept in memory until the message is sent. */
  data: string;
};

/** Files above this are skipped: they would blow the IPC payload and context. */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  log: "text/plain",
  ts: "text/plain",
  tsx: "text/plain",
  js: "text/plain",
  jsx: "text/plain",
  rs: "text/plain",
  py: "text/plain",
  go: "text/plain",
  html: "text/html",
  css: "text/plain",
  yaml: "text/plain",
  yml: "text/plain",
  toml: "text/plain",
};

function fileMime(file: File): string {
  if (file.type) return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/**
 * Pseudo-agent shown at the top of the agent menu, like opencode's plan mode.
 * It never reaches `onAgentChange`: picking it toggles read-only planning on
 * the current agent, and picking a real agent leaves the mode.
 */
const PLAN_MODE_ID = "__plan-mode__";

type ComposerProps = {
  agentId: string;
  modelId: string;
  busy: boolean;
  /** Restores an unsent message after a reload and saves it as it changes. */
  draftKey?: string;
  /** Blocks sending (e.g. no provider key configured). */
  disabled?: boolean;
  /** Shows the runtime provider/model instead of the simulated pickers. */
  fixedModel?: { name: string; provider?: string };
  /** Power-saver mode: a bare terminal-like prompt with no box or toolbar. */
  minimal?: boolean;
  /** Real agent profiles (desktop); replaces the simulated agent list. */
  agentOptions?: {
    id: string;
    label: string;
    description?: string;
    short?: string;
  }[];
  modelOptions?: { id: string; name: string; provider?: string }[];
  providerOptions?: { id: string; name: string; current?: boolean }[];
  skillOptions?: string[];
  mcpOptions?: string[];
  workspaceOptions?: { id: string; name: string; current?: boolean }[];
  onAgentChange?: (id: string) => void;
  onModelChange?: (id: string) => void;
  onProviderChange?: (id: string) => void;
  onWorkspaceChange?: (id: string) => void;
  onNewWorkspace?: () => void;
  onOpenSettings?: () => void;
  onSend: (text: string, attachments?: AgentAttachment[]) => void;
  /** When present, a stop button replaces the send button while busy. */
  onStop?: () => void;
  /** Enforced plan mode: writes are blocked until the user approves. */
  planMode?: boolean;
  onTogglePlanMode?: () => void;
};

export function Composer({
  agentId,
  modelId,
  busy,
  disabled = false,
  draftKey,
  fixedModel,
  minimal = false,
  agentOptions,
  modelOptions,
  providerOptions,
  skillOptions,
  mcpOptions,
  workspaceOptions,
  onAgentChange,
  onModelChange,
  onProviderChange,
  onWorkspaceChange,
  onNewWorkspace,
  onOpenSettings,
  onSend,
  onStop,
  planMode = false,
  onTogglePlanMode,
}: ComposerProps) {
  const { t } = useI18n();
  const [value, setValue] = useState(() =>
    draftKey ? readDraft(draftKey) : "",
  );
  const [files, setFiles] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [quickActive, setQuickActive] = useState(0);
  const [quickDismissed, setQuickDismissed] = useState(false);
  const [quickFolder, setQuickFolder] = useState<QuickGroup | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const selectedAgent = agentOptions?.find((entry) => entry.id === agentId) ??
    agentOptions?.[0];

  useEffect(() => {
    if (draftKey) writeDraft(draftKey, value);
  }, [draftKey, value]);

  const agent = findAgent(agentId);
  const model = models.find((entry) => entry.id === modelId) ?? models[0];
  const hasModelMenu = Boolean(
    modelOptions && modelOptions.length > 0 && onModelChange,
  );
  const selectedModel =
    modelOptions?.find((entry) => entry.id === modelId) ?? modelOptions?.[0];
  const canSend =
    (value.trim().length > 0 || files.length > 0) &&
    !disabled &&
    (!busy || Boolean(onStop));

  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = "0px";
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [value]);

  /**
   * `/` and `@` both open the same quick menu, like opencode. The token has to
   * be the last thing typed so the menu never appears in the middle of a word.
   */
  const trigger = useMemo(() => {
    const match = /(^|\s)([/@])([^\s]*)$/.exec(value);
    if (!match) return null;
    return {
      start: (match.index ?? 0) + match[1].length,
      query: match[3],
    };
  }, [value]);

  useEffect(() => {
    setQuickActive(0);
    // Typing turns the folder back into a global search.
    setQuickFolder(null);
  }, [trigger?.query]);

  useEffect(() => {
    setQuickDismissed(false);
  }, [value]);

  const quickItems = useMemo<QuickItem[]>(() => {
    const items: QuickItem[] = [];

    for (const entry of agentOptions ?? []) {
      items.push({
        id: `agent:${entry.id}`,
        group: "agent",
        label: entry.label,
        description: entry.description,
        badge: entry.short,
        current: entry.id === agentId,
        run: () => onAgentChange?.(entry.id),
      });
    }

    for (const entry of modelOptions ?? []) {
      items.push({
        id: `model:${entry.id}`,
        group: "model",
        label: entry.name,
        description: entry.provider,
        current: entry.id === modelId,
        run: () => onModelChange?.(entry.id),
      });
    }

    for (const entry of providerOptions ?? []) {
      items.push({
        id: `provider:${entry.id}`,
        group: "provider",
        label: entry.name,
        current: entry.current,
        run: () => onProviderChange?.(entry.id),
      });
    }

    for (const name of skillOptions ?? []) {
      items.push({
        id: `skill:${name}`,
        group: "skill",
        label: name,
        run: () => {},
      });
    }

    for (const name of mcpOptions ?? []) {
      items.push({
        id: `mcp:${name}`,
        group: "mcp",
        label: name,
        run: () => {},
      });
    }

    for (const entry of workspaceOptions ?? []) {
      items.push({
        id: `workspace:${entry.id}`,
        group: "workspace",
        label: entry.name,
        current: entry.current,
        run: () => onWorkspaceChange?.(entry.id),
      });
    }

    items.push({
      id: "action:new-workspace",
      group: "action",
      label: t("quick.newWorkspace"),
      run: () => onNewWorkspace?.(),
    });
    items.push({
      id: "action:settings",
      group: "action",
      label: t("quick.settings"),
      run: () => onOpenSettings?.(),
    });

    return items;
  }, [
    agentId,
    agentOptions,
    mcpOptions,
    modelId,
    modelOptions,
    onAgentChange,
    onModelChange,
    onNewWorkspace,
    onOpenSettings,
    onProviderChange,
    onWorkspaceChange,
    providerOptions,
    skillOptions,
    t,
    workspaceOptions,
  ]);

  const quickRows = useMemo<QuickRow[]>(() => {
    if (!trigger) return [];
    const needle = trigger.query.trim().toLowerCase();

    if (needle) {
      return quickItems
        .filter((item) =>
          `${item.label} ${item.description ?? ""} ${item.group}`
            .toLowerCase()
            .includes(needle),
        )
        .map((item) => ({ kind: "item", item }));
    }

    if (quickFolder) {
      return quickItems
        .filter((item) => item.group === quickFolder)
        .map((item) => ({ kind: "item", item }));
    }

    return GROUP_ORDER.flatMap((group) => {
      const count = quickItems.filter((item) => item.group === group).length;
      return count > 0 ? [{ kind: "folder" as const, group, count }] : [];
    });
  }, [quickFolder, quickItems, trigger]);

  const quickOpen = Boolean(trigger) && !quickDismissed;

  const submit = () => {
    const text = value.trim();
    // An image or file alone is a valid turn; give the model a short prompt.
    if ((!text && files.length === 0) || disabled) return;
    if (busy && !onStop) return;
    onSend(
      text || t("composer.attachmentOnly"),
      files.length > 0
        ? files.map((file) => ({
            name: file.name,
            mime: file.mime,
            data: file.data,
          }))
        : undefined,
    );
    setValue("");
    if (draftKey) writeDraft(draftKey, "");
    setFiles([]);
    setAttachError(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const removeFile = (id: string) => {
    setFiles((current) => current.filter((file) => file.id !== id));
  };

  /** Shared intake for the picker, drag-and-drop and clipboard paste. */
  const acceptFiles = useCallback(
    async (picked: File[]) => {
      const next: Attachment[] = [];
      let skipped = 0;
      for (const file of picked) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          skipped += 1;
          continue;
        }
        try {
          const data = toBase64(await file.arrayBuffer());
          next.push({
            id: `${file.name}-${file.size}-${next.length}-${Date.now()}`,
            name: file.name,
            mime: fileMime(file),
            size: file.size,
            data,
          });
        } catch {
          skipped += 1;
        }
      }
      if (next.length > 0) {
        setFiles((current) => [...current, ...next]);
      }
      setAttachError(
        skipped > 0 ? t("composer.attachSkipped", { count: skipped }) : null,
      );
    },
    [t],
  );

  const [dragActive, setDragActive] = useState(false);

  const onComposerDragOver = (event: ReactDragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragActive(true);
  };

  const onComposerDragLeave = (event: ReactDragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) {
      setDragActive(false);
    }
  };

  const onComposerDrop = (event: ReactDragEvent) => {
    event.preventDefault();
    setDragActive(false);
    const picked = [...event.dataTransfer.files];
    if (picked.length > 0) void acceptFiles(picked);
  };

  const onComposerPaste = (event: ReactClipboardEvent) => {
    const picked = [...(event.clipboardData?.files ?? [])];
    if (picked.length === 0) return;
    event.preventDefault();
    void acceptFiles(picked);
  };

  const pickQuick = (row: QuickRow) => {
    if (row.kind === "folder") {
      setQuickFolder(row.group);
      setQuickActive(0);
      return;
    }
    if (!trigger) return;
    const item = row.item;
    const before = value.slice(0, trigger.start);

    if (item.group === "skill") {
      setValue(`${before}${t("quick.skillHint", { name: item.label })} `);
    } else if (item.group === "mcp") {
      setValue(`${before}${t("quick.mcpHint", { name: item.label })} `);
    } else {
      setValue(before);
      item.run();
    }

    setQuickDismissed(true);
    setQuickFolder(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (quickOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setQuickActive((current) =>
          quickRows.length === 0 ? 0 : (current + 1) % quickRows.length,
        );
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setQuickActive((current) =>
          quickRows.length === 0
            ? 0
            : (current - 1 + quickRows.length) % quickRows.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const row = quickRows[quickActive];
        if (row) pickQuick(row);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (quickFolder) {
          setQuickFolder(null);
          setQuickActive(0);
        } else {
          setQuickDismissed(true);
        }
        return;
      }
    }

    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      submit();
      return;
    }

    if (minimal && event.key === "Escape" && busy && onStop) {
      event.preventDefault();
      onStop();
    }
  };

  const quickMenu = quickOpen ? (
    <QuickMenu
      rows={quickRows}
      active={quickActive}
      folder={quickFolder}
      onHover={setQuickActive}
      onPick={pickQuick}
      onBack={() => {
        setQuickFolder(null);
        setQuickActive(0);
      }}
    />
  ) : null;

  if (minimal) {
    return (
      <div className="relative">
        {quickMenu}
        {planMode ? (
          <button
            type="button"
            onClick={onTogglePlanMode}
            title={t("plan.cancel")}
            aria-label={t("plan.modeName")}
            className="ms-1 mb-1 inline-flex items-center gap-1 rounded px-1 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ListChecks className="size-2.5" />
            {t("plan.modeName")}
          </button>
        ) : null}
        <div className="flex items-start gap-2 px-1 py-1">
          <span
            aria-hidden="true"
            className="mt-[7px] shrink-0 select-none font-mono text-[calc(12px*var(--font-scale))] text-muted-foreground/50"
          >
            ❯
          </span>
          <textarea
            ref={textareaRef}
            value={value}
            rows={1}
            dir="auto"
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onComposerPaste}
            placeholder={t("composer.placeholder")}
            aria-label={t("composer.placeholder")}
            className="block max-h-40 min-h-[30px] w-full resize-none bg-transparent py-1 text-[calc(13.5px*var(--font-scale))] leading-6 text-foreground outline-none placeholder:text-muted-foreground/60"
          />
        </div>
      </div>
    );
  }

  return (
    <div
      onDragOver={onComposerDragOver}
      onDragLeave={onComposerDragLeave}
      onDrop={onComposerDrop}
      className={cn(
        "relative rounded-b-xl",
        dragActive && "rounded-xl ring-2 ring-inset ring-ring/70",
      )}
    >
      {quickMenu}

      {files.length > 0 && (
        <div className="flex flex-wrap gap-1 px-2.5 pt-2">
          {files.map((file) => (
            <span
              key={file.id}
              className="flex max-w-[220px] items-center gap-1.5 rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
            >
              {file.mime.startsWith("image/") ? (
                <img
                  src={`data:${file.mime};base64,${file.data}`}
                  alt=""
                  className="size-8 shrink-0 rounded object-cover"
                />
              ) : (
                <FileCode className="size-2.5 shrink-0" />
              )}
              <span className="truncate" dir="ltr">
                {file.name}
              </span>
              <button
                type="button"
                onClick={() => removeFile(file.id)}
                title={t("composer.remove", { name: file.name })}
                aria-label={t("composer.remove", { name: file.name })}
                className="grid size-3 place-items-center rounded-sm hover:bg-background hover:text-foreground"
              >
                <X className="size-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {attachError ? (
        <p className="px-2.5 pt-1 font-mono text-[calc(9.5px*var(--font-scale))] text-rose-600 dark:text-rose-400">
          {attachError}
        </p>
      ) : null}

      <textarea
        ref={textareaRef}
        value={value}
        rows={1}
        dir="auto"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onComposerPaste}
        placeholder={t("composer.placeholder")}
        aria-label={t("composer.placeholder")}
        className="block max-h-40 min-h-[46px] w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1.5 text-[calc(13.5px*var(--font-scale))] leading-6 text-foreground outline-none placeholder:text-muted-foreground"
      />

      <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            const picked = Array.from(event.target.files ?? []);
            event.target.value = "";
            void acceptFiles(picked);
          }}
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title={t("composer.attach")}
          aria-label={t("composer.attach")}
          className="grid size-7 shrink-0 place-items-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground"
        >
          <Plus weight="bold" className="size-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setValue((current) => {
              const next = current.replace(/\s*$/, "");
              return `${next}${next ? " " : ""}/`;
            });
            setQuickDismissed(false);
            setQuickFolder(null);
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
          title={t("quick.hint")}
          aria-label={t("quick.hint")}
          className="grid size-7 shrink-0 place-items-center rounded-md border border-transparent font-mono text-[calc(13px*var(--font-scale))] text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground"
        >
          /
        </button>

        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />

        {agentOptions ? (
          <SelectMenu
            value={planMode ? PLAN_MODE_ID : (selectedAgent?.id ?? agentId)}
            label={t("composer.chooseAgent")}
            onChange={(id) => {
              if (id === PLAN_MODE_ID) {
                if (!planMode) onTogglePlanMode?.();
                return;
              }
              // Choosing a real agent leaves the read-only planning mode.
              if (planMode) onTogglePlanMode?.();
              onAgentChange?.(id);
            }}
            options={[
              ...(onTogglePlanMode
                ? [
                    {
                      id: PLAN_MODE_ID,
                      label: t("plan.modeName"),
                      description: t("plan.modeDesc"),
                      preview: "P",
                    },
                  ]
                : []),
              ...agentOptions.map((entry, index) => ({
                id: entry.id,
                label: entry.label,
                description: entry.description,
                preview: entry.short,
                separatorBefore: Boolean(onTogglePlanMode) && index === 0,
              })),
            ]}
            menuClassName="w-72"
          >
            {() =>
              planMode ? (
                <>
                  <span className="grid size-4 shrink-0 place-items-center rounded-[3px] border border-foreground/30 bg-foreground text-background">
                    <ListChecks weight="bold" className="size-2.5" />
                  </span>
                  <span className="max-w-24 truncate text-[calc(10.5px*var(--font-scale))] font-medium text-foreground">
                    {t("plan.modeName")}
                  </span>
                </>
              ) : (
                <>
                  <span className="grid size-4 shrink-0 place-items-center rounded-[3px] border border-border bg-card font-mono text-[calc(7.5px*var(--font-scale))] font-semibold text-foreground/80">
                    {selectedAgent?.short || "AI"}
                  </span>
                  <span className="max-w-24 truncate text-[calc(10.5px*var(--font-scale))] text-foreground/80">
                    {selectedAgent?.label ?? t("composer.chooseAgent")}
                  </span>
                </>
              )
            }
          </SelectMenu>
        ) : null}

        {hasModelMenu ? (
          <>
            <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
            <SelectMenu
              value={selectedModel?.id ?? modelId}
              label={t("composer.chooseModel")}
              onChange={(id) => onModelChange?.(id)}
              options={(modelOptions ?? []).map((entry) => ({
                id: entry.id,
                label: entry.name,
                description: entry.provider,
              }))}
              menuClassName="w-[300px]"
            >
              {() => (
                <>
                  <Cpu className="size-3 shrink-0" />
                  <span className="max-w-40 truncate text-[calc(10.5px*var(--font-scale))] text-foreground/80" dir="ltr">
                    {selectedModel?.name ?? fixedModel?.name ?? model.name}
                  </span>
                  {selectedModel?.provider || fixedModel?.provider ? (
                    <span className="hidden text-[calc(9px*var(--font-scale))] text-muted-foreground sm:inline">
                      {selectedModel?.provider ?? fixedModel?.provider}
                    </span>
                  ) : null}
                </>
              )}
            </SelectMenu>
          </>
        ) : fixedModel ? (
          <>
            <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
            <span
              className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-[calc(10.5px*var(--font-scale))] text-foreground/80"
              title={fixedModel.provider}
            >
              <Cpu className="size-3 shrink-0" />
              <span className="max-w-40 truncate" dir="ltr">
                {fixedModel.name}
              </span>
              {fixedModel.provider ? (
                <span className="hidden text-[calc(9px*var(--font-scale))] text-muted-foreground sm:inline">
                  {fixedModel.provider}
                </span>
              ) : null}
            </span>
          </>
        ) : (
          <>
            {!agentOptions ? (
              <SelectMenu
                value={agentId}
                label={t("composer.chooseAgent")}
                onChange={(id) => onAgentChange?.(id)}
                options={agents.map((entry) => ({
                  id: entry.id,
                  label: t(entry.nameKey),
                  description: t(entry.roleKey),
                  preview: entry.short,
                }))}
                menuClassName="w-72"
              >
                {() => (
                  <>
                    <span className="grid size-4 shrink-0 place-items-center rounded-[3px] border border-border bg-card font-mono text-[calc(7.5px*var(--font-scale))] font-semibold text-foreground/80">
                      {agent.short}
                    </span>
                    <span className="max-w-24 truncate text-[calc(10.5px*var(--font-scale))] text-foreground/80">
                      {t(agent.nameKey)}
                    </span>
                  </>
                )}
              </SelectMenu>
            ) : null}

            <SelectMenu
              value={model.id}
              label={t("composer.chooseModel")}
              onChange={(id) => onModelChange?.(id)}
              options={models.map((entry) => ({
                id: entry.id,
                label: entry.name,
                description: entry.provider,
                meta: `${entry.context}`,
                badge: entry.provider === "Local" ? t("topbar.local") : undefined,
              }))}
              menuClassName="w-[300px]"
            >
              {() => (
                <>
                  <Cpu className="size-3 shrink-0" />
                  <span className="max-w-28 truncate text-[calc(10.5px*var(--font-scale))] text-foreground/80">
                    {model.name}
                  </span>
                </>
              )}
            </SelectMenu>
          </>
        )}

        <span className="ms-auto flex items-center gap-1">
          {!fixedModel && !hasModelMenu ? (
            <span className="hidden items-center gap-1 pe-1 font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground/50 sm:flex">
              {model.context} {t("composer.context")}
            </span>
          ) : (
            <span className="hidden pe-1 font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground/40 sm:flex">
              {t("quick.hint")}
            </span>
          )}
          {/* One button, two states: it stops while the agent runs, sends otherwise. */}
          {busy && onStop ? (
            <button
              type="button"
              onClick={onStop}
              title={t("composer.stop")}
              aria-label={t("composer.stop")}
              className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-background text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Stop weight="fill" className="size-3" />
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={!canSend}
              title={t("composer.send")}
              aria-label={t("composer.send")}
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-md bg-foreground text-background transition-all",
                "hover:opacity-85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                "disabled:pointer-events-none disabled:opacity-25",
              )}
            >
              <ArrowUp weight="bold" className="size-3.5" />
            </button>
          )}
        </span>
      </div>
    </div>
  );
}
