import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowDown,
  ArrowSquareOut,
  ArrowUp,
  CaretDown,
  Check,
  Circle,
  CircleNotch,
  Copy,
  FloppyDisk,
  MagnifyingGlass,
  ShareNetwork,
  X,
} from "@phosphor-icons/react";
import type { ChatMessage, DiffLine, ToolStatus } from "@/lib/chat-data";
import { Markdown } from "@/components/chat/Markdown";
import { toolAction } from "@/lib/tool-display";
import { useI18n, type TKey } from "@/lib/i18n";
import { formatNumber } from "@/lib/format";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { Collapse } from "@/components/ui/collapse";

/* ------------------------------------------------------------------ */
/* Reasoning                                                           */
/* ------------------------------------------------------------------ */

function Dots() {
  return (
    <span className="thinking-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Step status                                                         */
/* ------------------------------------------------------------------ */

export type StepState = "pending" | "running" | "success" | "error";

/**
 * The single status vocabulary of the transcript, mirroring opencode:
 * a hollow circle while a step is queued, a spinner while it runs, a check
 * when it finishes and a cross when it fails. Every row uses the same glyph
 * so a glance down the timeline reads as one consistent column.
 */
function StepIcon({
  state,
  className,
}: {
  state: StepState;
  className?: string;
}) {
  if (state === "running") {
    return (
      <CircleNotch
        weight="bold"
        aria-hidden="true"
        className={cn("size-2.5 shrink-0 animate-spin text-amber-500", className)}
      />
    );
  }
  if (state === "success") {
    return (
      <Check
        weight="bold"
        aria-hidden="true"
        className={cn("size-2.5 shrink-0 text-emerald-500", className)}
      />
    );
  }
  if (state === "error") {
    return (
      <X
        weight="bold"
        aria-hidden="true"
        className={cn("size-2.5 shrink-0 text-rose-500", className)}
      />
    );
  }
  return (
    <Circle
      weight="bold"
      aria-hidden="true"
      className={cn("size-2.5 shrink-0 text-muted-foreground/35", className)}
    />
  );
}

function toolState(status: ToolStatus): StepState {
  if (status === "success") return "success";
  if (status === "error" || status === "denied") return "error";
  if (status === "pending") return "pending";
  return "running";
}

/** Copies a whole message; shown on hover in the message header. */
function CopyMessageButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard blocked: the text stays selectable */
    }
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={copied ? t("chat.copied") : t("chat.copy")}
      aria-label={t("chat.copy")}
      className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-hover:opacity-100"
    >
      {copied ? (
        <Check weight="bold" className="size-3" />
      ) : (
        <Copy className="size-3" />
      )}
    </button>
  );
}

/** Saves a reply as a Markdown file next to the user's other downloads. */
function downloadReply(text: string) {
  const stamp = new Date()
    .toISOString()
    .slice(0, 19)
    .replace(/[:T]/g, "-");
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `cersei-${stamp}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function iconButtonClass() {
  return "grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
}

/** Copy / regenerate / share / save plus who answered, shown on hover. */
function MessageActions({
  text,
  agentLabel,
  modelLabel,
  time,
  tokens,
  onRegenerate,
}: {
  text: string;
  agentLabel: string;
  modelLabel?: string;
  time?: string;
  tokens?: number;
  onRegenerate?: () => void;
}) {
  const { t } = useI18n();
  const [done, setDone] = useState<"copy" | "share" | null>(null);

  const flash = (kind: "copy" | "share") => {
    setDone(kind);
    window.setTimeout(() => setDone(null), 1200);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      flash("copy");
    } catch {
      /* clipboard blocked: the text stays selectable */
    }
  };

  const share = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: agentLabel, text });
        return;
      }
      await navigator.clipboard.writeText(text);
      flash("share");
    } catch {
      /* the user cancelled the share sheet */
    }
  };

  const meta = [
    agentLabel,
    modelLabel,
    time,
    typeof tokens === "number" ? t("agent.usage", { tokens: formatNumber(tokens) }) : undefined,
  ].filter((value): value is string => Boolean(value && value.trim()));

  return (
    <div className="pointer-events-none mt-1 flex items-center gap-1.5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {meta.map((value, index) => (
          <span key={index} className="flex min-w-0 items-center gap-1.5">
            {index > 0 ? (
              <span aria-hidden="true" className="text-muted-foreground/50">
                ·
              </span>
            ) : null}
            <span className="max-w-[14rem] truncate" title={value}>
              {value}
            </span>
          </span>
        ))}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => void copy()}
          title={done === "copy" ? t("chat.copied") : t("chat.copy")}
          aria-label={t("chat.copy")}
          className={iconButtonClass()}
        >
          {done === "copy" ? (
            <Check weight="bold" className="size-3" />
          ) : (
            <Copy className="size-3" />
          )}
        </button>
        {onRegenerate ? (
          <button
            type="button"
            onClick={onRegenerate}
            title={t("chat.regenerate")}
            aria-label={t("chat.regenerate")}
            className={iconButtonClass()}
          >
            <ArrowClockwise className="size-3" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void share()}
          title={t("chat.share")}
          aria-label={t("chat.share")}
          className={iconButtonClass()}
        >
          {done === "share" ? (
            <Check weight="bold" className="size-3" />
          ) : (
            <ShareNetwork className="size-3" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            downloadReply(text);
            toast.success(t("toast.saved"));
          }}
          title={t("chat.save")}
          aria-label={t("chat.save")}
          className={iconButtonClass()}
        >
          <FloppyDisk className="size-3" />
        </button>
      </span>
    </div>
  );
}

function ReasoningBlock({ message }: { message: Extract<ChatMessage, { kind: "reasoning" }> }) {
  const { t } = useI18n();
  // Thinking stays folded by default; the user opens it on purpose.
  const [open, setOpen] = useState(false);

  return (
    <div className="group/step">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title={open ? t("reasoning.hide") : t("reasoning.show")}
        className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-start transition-colors hover:bg-muted/30"
      >
        <StepIcon state={message.running ? "running" : "success"} />
        <span
          className={cn(
            "text-[calc(10.5px*var(--font-scale))]",
            message.running
              ? "font-medium text-foreground/85"
              : "text-muted-foreground/80",
          )}
        >
          {message.running
            ? t("reasoning.thinking")
            : t("reasoning.thought", { s: message.seconds })}
        </span>
        {message.running ? <Dots /> : null}
        <CaretDown
          weight="bold"
          className={cn(
            "size-2.5 shrink-0 text-muted-foreground/40 transition-transform",
            open ? "rotate-0" : "-rotate-90 rtl:rotate-90",
          )}
        />
      </button>
      <Collapse open={open}>
        <div
          dir="auto"
          className="ms-3 mt-1 max-h-72 overflow-y-auto border-s-2 border-border/60 py-1 pe-2 ps-3"
        >
          <p className="whitespace-pre-wrap break-words text-[calc(11.5px*var(--font-scale))] leading-6 text-muted-foreground/90">
            {message.text || (message.thoughtKey ? t(message.thoughtKey) : "")}
          </p>
        </div>
      </Collapse>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Diff / edit                                                         */
/* ------------------------------------------------------------------ */

/** A collapsed edit block shows a dozen lines around the change. */
const DIFF_PREVIEW_LINES = 12;

type DiffPreview = {
  head: DiffLine[];
  tail: DiffLine[];
  hidden: number;
};

function diffPreview(lines: DiffLine[]): DiffPreview | null {
  if (lines.length <= DIFF_PREVIEW_LINES) return null;
  const headSize = Math.ceil(DIFF_PREVIEW_LINES / 2);
  const tailSize = DIFF_PREVIEW_LINES - headSize;
  return {
    head: lines.slice(0, headSize),
    tail: lines.slice(-tailSize),
    hidden: lines.length - headSize - tailSize,
  };
}

/**
 * Real new-file line numbers for a diff, tracked from the `@@ … +start @@`
 * hunk headers. Deletions and hunk headers get none (blank gutter); added
 * and context lines consume the next new-file number.
 */
function diffLineNumbers(lines: DiffLine[]): (number | null)[] {
  let next = 1;
  return lines.map((line) => {
    if (line.kind === "hunk") {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line.text.trim());
      if (match) next = Number(match[1]);
      return null;
    }
    if (line.kind === "del") return null;
    const current = next;
    next += 1;
    return current;
  });
}

function DiffRow({ line, number }: { line: DiffLine; number: number | null }) {
  if (line.kind === "hunk") {
    return (
      <div className="flex bg-muted/60 py-0.5">
        <span className="w-8 shrink-0" />
        <span className="w-4 shrink-0" />
        <span className="whitespace-pre text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
          {line.text}
        </span>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex",
        line.kind === "add" &&
          "bg-emerald-500/[0.08] dark:bg-emerald-400/[0.09]",
        line.kind === "del" && "bg-rose-500/[0.08] dark:bg-rose-400/[0.09]",
      )}
    >
      <span className="w-8 shrink-0 select-none pe-2 text-end text-[calc(9.5px*var(--font-scale))] leading-[calc(19px*var(--font-scale))] text-muted-foreground/80">
        {number ?? ""}
      </span>
      <span
        className={cn(
          "w-4 shrink-0 select-none text-center text-[calc(11px*var(--font-scale))] leading-[calc(19px*var(--font-scale))]",
          line.kind === "add" && "text-emerald-600 dark:text-emerald-400",
          line.kind === "del" && "text-rose-600 dark:text-rose-400",
          line.kind === "context" && "text-transparent",
        )}
      >
        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
      </span>
      <span
        className={cn(
          "whitespace-pre pe-4 text-[calc(11px*var(--font-scale))] leading-[calc(19px*var(--font-scale))]",
          line.kind === "add" && "text-emerald-900 dark:text-emerald-200",
          line.kind === "del" && "text-rose-900 dark:text-rose-200",
          line.kind === "context" && "text-foreground/80",
        )}
      >
        {line.text || " "}
      </span>
    </div>
  );
}

function EditBlock({ message }: { message: Extract<ChatMessage, { kind: "edit" }> }) {
  const { t } = useI18n();
  // Open while applying; collapse on completion unless the user opened it.
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const [expanded, setExpanded] = useState(false);
  const { spec, applying } = message;
  const open = userOpen ?? applying;
  const isWrite = toolAction(message.toolName).kind === "write";
  const preview = diffPreview(spec.lines);
  const lineNumbers = diffLineNumbers(spec.lines);

  return (
    <div className="group/tool">
      <div className="flex items-center gap-1.5 rounded px-1 py-[3px] transition-colors hover:bg-muted/30">
        <button
          type="button"
          onClick={() => setUserOpen(!open)}
          aria-expanded={open}
          title={open ? t("edit.hide") : t("edit.show")}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-start"
        >
          <StepIcon state={applying ? "running" : "success"} />
          <span className="shrink-0 text-[calc(11px*var(--font-scale))] font-medium text-foreground/85">
            {applying
              ? isWrite
                ? t("tool.live.write")
                : t("edit.editing")
              : isWrite
                ? t("tool.action.write")
                : t("edit.edited")}
          </span>
          <span
            dir="ltr"
            className="min-w-0 truncate font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground"
          >
            {spec.file}
          </span>
          {!applying ? (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[calc(9px*var(--font-scale))]">
              <span className="text-emerald-600 dark:text-emerald-400">
                +{spec.additions}
              </span>
              <span className="text-rose-600 dark:text-rose-400">
                −{spec.deletions}
              </span>
            </span>
          ) : null}
          <CaretDown
            weight="bold"
            className={cn(
              "size-2.5 shrink-0 text-muted-foreground/40 transition-transform",
              open ? "rotate-0" : "-rotate-90 rtl:rotate-90",
            )}
          />
        </button>
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("cersei:open-file", {
                detail: { path: spec.file, line: spec.line },
              }),
            )
          }
          title={t("edit.open")}
          aria-label={t("edit.open")}
          className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none group-hover/tool:opacity-100"
        >
          <ArrowSquareOut className="size-3" />
        </button>
      </div>

      {applying ? (
        <div className="edit-progress ms-5" aria-hidden="true">
          <span />
        </div>
      ) : null}

      <Collapse open={open}>
        {applying ? (
          <div className="ms-5 mt-1 space-y-1 rounded-md border border-border/60 bg-card/30 py-2 ps-2.5 pe-2">
            {[82, 64, 73, 48].map((width, index) => (
              <div
                key={index}
                className="skeleton-line h-2 rounded-sm"
                style={{ width: `${width}%` }}
              />
            ))}
          </div>
        ) : (
          <div
            className="ms-5 mt-1 overflow-x-auto rounded-md border border-border/60 bg-card/30 py-1"
            dir="ltr"
          >
            <div className="min-w-max" dir="ltr">
              {preview && !expanded ? (
                <>
                  {preview.head.map((line, index) => (
                    <DiffRow key={index} line={line} number={lineNumbers[index]} />
                  ))}
                  <div className="flex bg-muted/40 py-0.5">
                    <span className="w-8 shrink-0" />
                    <span className="w-4 shrink-0" />
                    <span className="whitespace-pre text-[calc(10px*var(--font-scale))] italic text-muted-foreground/70">
                      {t("edit.hidden", { count: preview.hidden })}
                    </span>
                  </div>
                  {preview.tail.map((line, index) => (
                    <DiffRow
                      key={`tail-${index}`}
                      line={line}
                      number={
                        lineNumbers[preview.head.length + preview.hidden + index]
                      }
                    />
                  ))}
                </>
              ) : (
                spec.lines.map((line, index) => (
                  <DiffRow key={index} line={line} number={lineNumbers[index]} />
                ))
              )}
            </div>
            {preview ? (
              <button
                type="button"
                onClick={() => setExpanded((current) => !current)}
                className="mt-1 flex w-full items-center justify-center gap-1 border-t border-border/50 px-2 py-1 text-[calc(10px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
              >
                <CaretDown
                  weight="bold"
                  className={cn(
                    "size-2.5 transition-transform",
                    expanded ? "rotate-180" : "rotate-0",
                  )}
                />
                {expanded
                  ? t("edit.showLess")
                  : t("edit.showMore", { count: preview.hidden })}
              </button>
            ) : null}
          </div>
        )}
      </Collapse>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Tool call                                                           */
/* ------------------------------------------------------------------ */

function ToolBlock({ message }: { message: Extract<ChatMessage, { kind: "tool" }> }) {
  const { t } = useI18n();
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const outputRef = useRef<HTMLPreElement>(null);
  const { status } = message;
  const hasOutput = Boolean(message.output);
  const failed = status === "error" || status === "denied";
  const pending = status === "pending";
  const running = status === "running" || pending;
  const action = toolAction(message.toolName);
  const skillName =
    action.kind === "skill" && typeof message.metadata?.skill_name === "string"
      ? message.metadata.skill_name
      : null;
  const label = running
    ? action.liveKey
    : skillName
      ? "tool.action.skillLoaded"
      : action.labelKey;
  const detail = message.detail ?? message.command;
  const isRun = action.kind === "run";
  const canExpand = hasOutput || isRun;
  // `Skill` results carry the loaded skill's shape; show it without parsing
  // the prompt body the model received.
  const skillFormat =
    action.kind === "skill" && typeof message.metadata?.format === "string"
      ? message.metadata.format.toLowerCase()
      : null;
  const savings =
    message.compression && message.compression.savingsPct >= 1
      ? Math.round(message.compression.savingsPct)
      : null;
  const opensFile =
    action.kind === "read" || action.kind === "write" || action.kind === "edit";
  // Running shell commands stream their output live: auto-open the block and
  // keep the tail pinned. Everything else opens only on demand.
  const open = userOpen ?? (isRun && running);

  useEffect(() => {
    const node = outputRef.current;
    if (node && running && open) node.scrollTop = node.scrollHeight;
  }, [message.output, running, open]);

  const toggle = () => {
    if (canExpand) setUserOpen(!open);
  };

  return (
    <div className="group/tool">
      <div
        className={cn(
          "flex items-center gap-1 rounded px-1 py-[3px] transition-colors",
          canExpand && "hover:bg-muted/30",
        )}
      >
        <button
          type="button"
          onClick={toggle}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 text-start",
            canExpand ? "cursor-pointer" : "cursor-default",
          )}
        >
          <StepIcon state={toolState(status)} />
          <span className="shrink-0 text-[calc(11px*var(--font-scale))] font-medium text-foreground/85">
            {t(label)}
          </span>
          {pending ? (
            <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1 py-px font-mono text-[calc(9.5px*var(--font-scale))] text-amber-700 dark:text-amber-400">
              {t("tool.action.waiting")}
            </span>
          ) : null}
          {failed ? (
            <span className="shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-rose-600 dark:text-rose-400">
              {status === "denied" ? t("approval.denied") : t("tool.failed")}
            </span>
          ) : null}
          {detail ? (
            <span
              dir="ltr"
              className="min-w-0 truncate font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground"
            >
              {detail}
            </span>
          ) : null}
          {message.range ? (
            <span
              dir="ltr"
              className="shrink-0 rounded border border-border/60 bg-muted/30 px-1 py-px font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
            >
              {message.range}
            </span>
          ) : null}
          {skillFormat ? (
            <span className="shrink-0 rounded border border-border/60 bg-muted/30 px-1 py-px font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
              {skillFormat}
            </span>
          ) : null}
          {savings !== null ? (
            <span className="shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-emerald-700/80 dark:text-emerald-400/80">
              −{savings}%
            </span>
          ) : null}
          {message.metaKey && !running ? (
            <span className="shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
              {t(message.metaKey, { count: message.metaCount ?? 0 })}
            </span>
          ) : null}
          {!running && message.duration ? (
            <span className="shrink-0 font-mono text-[calc(10px*var(--font-scale))] tabular-nums text-muted-foreground">
              {message.duration}
            </span>
          ) : null}
          {canExpand ? (
            <CaretDown
              weight="bold"
              className={cn(
                "size-2.5 shrink-0 text-muted-foreground/40 transition-transform",
                open ? "rotate-0" : "-rotate-90 rtl:rotate-90",
              )}
            />
          ) : null}
        </button>

        {isRun && failed ? (
          <span className="shrink-0 rounded bg-rose-500/10 px-1 font-mono text-[calc(9.5px*var(--font-scale))] text-rose-600 dark:text-rose-400">
            {t("tool.exit")}
          </span>
        ) : null}
        {opensFile && detail ? (
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("cersei:open-file", {
                  detail: {
                    path: detail,
                    line: message.range
                      ? Number(message.range.split("-")[0]) || undefined
                      : undefined,
                  },
                }),
              )
            }
            title={t("edit.open")}
            aria-label={t("edit.open")}
            className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none group-hover/tool:opacity-100"
          >
            <ArrowSquareOut className="size-3" />
          </button>
        ) : null}
      </div>

      <Collapse open={open && canExpand}>
        {isRun ? (
          <div className="ms-5 mt-1 overflow-hidden rounded-md border border-border/60 bg-card/40">
            <div className="flex items-center gap-1.5 border-b border-border/50 px-2 py-1 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground">
              <span aria-hidden="true" className="text-foreground/40">
                $
              </span>
              <code dir="ltr" className="truncate text-foreground/70" title={detail}>
                {detail}
              </code>
            </div>
            <pre
              ref={outputRef}
              dir="ltr"
              className="code-surface max-h-56 overflow-auto px-2.5 py-2 font-mono text-[calc(11px*var(--font-scale))] leading-[calc(19px*var(--font-scale))] text-[var(--code-fg)]"
            >
              {message.output || t("tool.noOutput")}
            </pre>
          </div>
        ) : (
          <pre
            dir="ltr"
            className="code-surface ms-5 mt-1 max-h-56 overflow-auto rounded-md border border-border/60 px-2.5 py-2 font-mono text-[calc(11px*var(--font-scale))] leading-[calc(19px*var(--font-scale))] text-[var(--code-fg)]"
          >
            {message.output}
          </pre>
        )}
      </Collapse>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Errors & notices                                                    */
/* ------------------------------------------------------------------ */

function ErrorBlock({
  message,
  onRetry,
}: {
  message: Extract<ChatMessage, { kind: "error" }>;
  /** Resumable retry for the latest failure; rendered as a small action
      inside the error event itself, like the message action buttons. */
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  // Capacity blips (429/503…) get their explanation inside the card instead
  // of a separate separator notice after it.
  const providerBusy =
    /(^|\D)(429|503)(\D|$)|unavailable|resource_exhausted|high demand|overloaded/i.test(
      message.text,
    );
  return (
    <div className="animate-rise flex gap-2 rounded-lg border border-rose-500/25 bg-rose-500/[0.06] px-3 py-2">
      <X weight="bold" className="mt-0.5 size-3.5 shrink-0 text-rose-500" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[calc(9.5px*var(--font-scale))] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400">
            {t("agent.error")}
          </span>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              title={t("agent.retryHint")}
              aria-label={t("agent.retry")}
              className="ms-auto flex shrink-0 items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[calc(10px*var(--font-scale))] font-medium text-rose-600 transition-colors hover:bg-rose-500/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:text-rose-400"
            >
              <ArrowClockwise className="size-3" />
              {t("agent.retry")}
            </button>
          ) : null}
        </div>
        <p
          dir="auto"
          className="mt-0.5 whitespace-pre-wrap break-words font-mono text-[calc(11px*var(--font-scale))] leading-5 text-foreground/85"
        >
          {message.text}
        </p>
        {providerBusy ? (
          <p className="mt-1 text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
            {t("agent.providerBusy")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function NoticeLine({
  message,
}: {
  message: Extract<ChatMessage, { kind: "notice" }>;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground/80">
      <span className="h-px flex-1 bg-border/60" />
      <span>
        {message.text ?? (message.textKey ? t(message.textKey) : "")} ·{" "}
        {message.time}
      </span>
      <span className="h-px flex-1 bg-border/60" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity group                                                      */
/* ------------------------------------------------------------------ */

/** Day divider for long/restored transcripts: اليوم / أمس / full date. */
function DateSeparator({ at }: { at: number }) {
  const { t, lang } = useI18n();
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const label =
    date.toDateString() === today.toDateString()
      ? t("chat.today")
      : date.toDateString() === yesterday.toDateString()
        ? t("chat.yesterday")
        : new Intl.DateTimeFormat(lang === "ar" ? "ar-u-nu-latn" : "en", {
            day: "numeric",
            month: "long",
            year: "numeric",
          }).format(date);
  return (
    <div className="flex items-center gap-2 py-0.5" role="separator">
      <span className="h-px flex-1 bg-border/60" />
      <span className="text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground">
        {label}
      </span>
      <span className="h-px flex-1 bg-border/60" />
    </div>
  );
}

type ActivityItem = Extract<ChatMessage, { kind: "reasoning" | "tool" | "edit" }>;

function isLive(item: ActivityItem) {
  if (item.kind === "reasoning") return item.running;
  if (item.kind === "edit") return item.applying;
  return item.status === "running" || item.status === "pending";
}

function liveItems(items: ActivityItem[]) {
  return items.some(isLive);
}

type ActivityCounts = Record<
  "run" | "read" | "search" | "write" | "edit" | "other",
  number
>;

/** Counts the work in one burst so the header can read like opencode. */
function activityCounts(items: ActivityItem[]): ActivityCounts {
  const counts: ActivityCounts = {
    run: 0,
    read: 0,
    search: 0,
    write: 0,
    edit: 0,
    other: 0,
  };

  for (const item of items) {
    if (item.kind === "edit") {
      if (toolAction(item.toolName).kind === "write") {
        counts.write += 1;
      } else {
        counts.edit += 1;
      }
      continue;
    }
    if (item.kind !== "tool") continue;
    const kind = toolAction(item.toolName).kind;
    if (
      kind === "run" ||
      kind === "read" ||
      kind === "search" ||
      kind === "write"
    ) {
      counts[kind] += 1;
    } else {
      counts.other += 1;
    }
  }

  return counts;
}

function activitySummary(
  items: ActivityItem[],
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  const counts = activityCounts(items);
  const parts: string[] = [];
  if (counts.run) parts.push(t("activity.count.run", { count: counts.run }));
  if (counts.read) parts.push(t("activity.count.read", { count: counts.read }));
  if (counts.search) {
    parts.push(t("activity.count.search", { count: counts.search }));
  }
  if (counts.write) {
    parts.push(t("activity.count.write", { count: counts.write }));
  }
  if (counts.edit) parts.push(t("activity.count.edit", { count: counts.edit }));
  if (counts.other) {
    parts.push(t("activity.count.other", { count: counts.other }));
  }
  if (parts.length === 0) return "";
  const summary = parts.join(" · ");
  return counts.run > 0 ? t("activity.ran", { summary }) : summary;
}

function liveStep(items: ActivityItem[]) {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (isLive(items[index])) return items[index];
  }
  return null;
}

function stepDetail(item: ActivityItem): string | undefined {
  if (item.kind === "tool") return item.detail ?? item.command;
  if (item.kind === "edit") return item.spec.file;
  return undefined;
}

/**
 * One burst of work, rendered as a flat timeline like opencode: a status glyph
 * plus a summary line (`Ran 6 commands · 4 reads · 2 searches`) and the
 * individual steps underneath. A single step skips the summary so the row is
 * exactly as tall as the work it describes.
 */
function ActivityGroup({
  items,
  registerRef,
}: {
  items: ActivityItem[];
  registerRef: (id: string, node: HTMLDivElement | null) => void;
}) {
  const { t } = useI18n();
  const live = liveItems(items);
  // Folded by default — even mid-turn: the header only carries the live
  // counts, and unfolding reveals every step, running or finished.
  const [open, setOpen] = useState(false);

  const seconds = items.reduce(
    (total, item) => total + (item.kind === "reasoning" ? item.seconds : 0),
    0,
  );
  const summary = activitySummary(items, t);
  const running = liveStep(items);
  const detail = running ? stepDetail(running) : undefined;

  const body = (
    <div className="mt-0.5 ms-1 space-y-px border-s border-border/40 ps-2">
      {items.map((item) => {
        const row =
          item.kind === "reasoning" ? (
            <ReasoningBlock message={item} />
          ) : item.kind === "edit" ? (
            <EditBlock message={item} />
          ) : (
            <ToolBlock message={item} />
          );
        return (
          <div
            key={item.id}
            data-message-id={item.id}
            ref={(node) => registerRef(item.id, node)}
          >
            {row}
          </div>
        );
      })}
    </div>
  );

  if (items.length === 1) {
    const item = items[0];
    return (
      <div className="activity-group" data-message-id={item.id} ref={(node) => registerRef(item.id, node)}>
        {item.kind === "reasoning" ? (
          <ReasoningBlock message={item} />
        ) : item.kind === "edit" ? (
          <EditBlock message={item} />
        ) : (
          <ToolBlock message={item} />
        )}
      </div>
    );
  }

  return (
    <div className="activity-group">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title={open ? t("activity.hide") : t("activity.show")}
        className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-start transition-colors hover:bg-muted/30"
      >
        <span className="shrink-0 text-[calc(12px*var(--font-scale))] font-semibold text-foreground">
          {summary ||
            (live
              ? t("activity.running")
              : seconds > 0
                ? t("activity.thinking", { s: seconds })
                : t("activity.title"))}
        </span>
        {detail ? (
          <span
            dir="ltr"
            className="min-w-0 truncate font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
          >
            {detail}
          </span>
        ) : null}
        <CaretDown
          weight="bold"
          className={cn(
            "size-2.5 shrink-0 text-muted-foreground/40 transition-transform",
            open ? "rotate-0" : "-rotate-90 rtl:rotate-90",
          )}
        />
      </button>

      <Collapse open={open}>{body}</Collapse>
    </div>
  );
}

/**
 * Live status line. It stays pinned at the end of the transcript for the whole
 * turn, so the user always sees which action is running and gets an unmistakable
 * pulsing cue even while a long tool call streams no output.
 */
/** Live turn clock: `12s`, then `1:05`, then `12:40`. */
function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0
    ? `${minutes}:${String(seconds).padStart(2, "0")}`
    : `${seconds}s`;
}

function WorkingRow({
  label,
  detail,
  status,
  elapsed,
}: {
  label: string;
  detail?: string;
  status?: string | null;
  /** Seconds since the turn started, while busy. */
  elapsed?: number | null;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="animate-rise flex items-center gap-2 px-1 py-1 text-[calc(11px*var(--font-scale))]"
    >
      <StepIcon state="running" className="size-3" />
      <span className="shrink-0 font-medium text-foreground/85">{label}</span>
      {detail ? (
        <span
          dir="ltr"
          title={detail}
          className="min-w-0 truncate font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground"
        >
          {detail}
        </span>
      ) : null}
      {/* One status line only: runtime notices (retry attempts with the
          provider error, MCP failures…) follow the label inline instead of
          repeating the working state faintly at the far edge. */}
      {status ? (
        <span
          title={status}
          className="min-w-0 truncate font-medium text-amber-700 dark:text-amber-400"
        >
          {status}
        </span>
      ) : null}
      {elapsed !== null && elapsed !== undefined ? (
        <span
          dir="ltr"
          className="shrink-0 font-mono text-[calc(10px*var(--font-scale))] tabular-nums text-muted-foreground"
        >
          {formatElapsed(elapsed)}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Placeholder shown while an image generation job polls: a box the size of
 * the picture being generated, shimmering, with the completion percent
 * centered. Replaced by the finished image when the turn's text arrives.
 */
function ImageGeneratingPlaceholder({ percent }: { percent: number }) {
  const { t } = useI18n();
  const pct = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <div role="status" aria-live="polite" className="animate-rise px-1 py-1">
      <div className="relative flex aspect-square w-[min(440px,100%)] items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-muted/40">
        <div
          aria-hidden="true"
          className="absolute inset-0 animate-pulse bg-gradient-to-br from-muted/10 via-muted/50 to-muted/10"
        />
        <div className="relative text-center">
          <div
            dir="ltr"
            className="text-[calc(26px*var(--font-scale))] font-semibold leading-none text-foreground/85"
          >
            {pct}%
          </div>
          <div className="mt-1.5 text-[calc(11px*var(--font-scale))] text-muted-foreground">
            {t("agent.imageGeneratingLabel")}
          </div>
        </div>
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-1 bg-border/60"
        >
          <div
            className="h-full bg-foreground/70 transition-[width] duration-500"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </div>
  );
}


const suggestions: TKey[] = [
  "chat.suggestion.one",
  "chat.suggestion.two",
  "chat.suggestion.three",
];

/** Everything the in-chat search can match for one message. */
function searchableText(message: ChatMessage, t: (key: TKey) => string): string {
  switch (message.kind) {
    case "user":
    case "assistant":
      return message.text ?? (message.textKey ? t(message.textKey) : "");
    case "error":
      return message.text;
    case "notice":
      return message.text ?? (message.textKey ? t(message.textKey) : "");
    case "reasoning":
      return message.text ?? (message.thoughtKey ? t(message.thoughtKey) : "");
    case "tool":
      return [message.toolName, message.command, message.output]
        .filter(Boolean)
        .join("\n");
    case "edit":
      return message.spec.file;
    default:
      return "";
  }
}

type MessageListProps = {
  messages: ChatMessage[];
  agentLabel: string;
  /** Model that answers; shown in the per-reply footer. */
  modelLabel?: string;
  /** Pane that owns this list; used to route the header search button. */
  paneId: string;
  /** True while the runtime works on a turn. */
  busy?: boolean;
  /** Runtime notice for the live status line (retry, MCP startup…). */
  status?: string | null;
  /** Image-generation progress percent while a job polls, else null. */
  imageProgress?: number | null;
  onSuggestion: (key: TKey) => void;
  /** Re-runs a turn; the button sits under each finished reply. */
  onRegenerate?: (prompt: string) => void;
  /** Resumable retry for the latest failed turn; shown inside its error
      event in the transcript, not above the composer. */
  onRetry?: () => void;
};

type TurnPart =
  | { type: "activity"; id: string; items: ActivityItem[] }
  | { type: "text"; message: Extract<ChatMessage, { kind: "assistant" }> }
  | { type: "notice"; message: Extract<ChatMessage, { kind: "notice" }> }
  | { type: "error"; message: Extract<ChatMessage, { kind: "error" }> };

type TurnRow = {
  type: "turn";
  id: string;
  time: string;
  parts: TurnPart[];
  prompt: string;
};

type RenderRow =
  | { type: "user"; message: Extract<ChatMessage, { kind: "user" }> }
  | TurnRow
  | { type: "message"; message: ChatMessage }
  | { type: "date"; id: string; at: number };

function samePart(a: TurnPart, b: TurnPart): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "activity") {
    const other = b as Extract<TurnPart, { type: "activity" }>;
    return (
      a.id === other.id &&
      a.items.length === other.items.length &&
      a.items.every((item, index) => item === other.items[index])
    );
  }
  return a.message === (b as Extract<TurnPart, { type: "text" }>).message;
}

function sameTurn(a: TurnRow, b: TurnRow): boolean {
  return (
    a.prompt === b.prompt &&
    a.time === b.time &&
    a.parts.length === b.parts.length &&
    a.parts.every((part, index) => samePart(part, b.parts[index]))
  );
}

export function MessageList({
  messages,
  agentLabel,
  modelLabel,
  paneId,
  busy = false,
  status = null,
  imageProgress = null,
  onSuggestion,
  onRegenerate,
  onRetry,
}: MessageListProps) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const messageRefs = useRef(new Map<string, HTMLDivElement>());
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  /**
   * Follow the stream only while the user is at the bottom. Before this, every
   * token forced a scroll, so reading earlier output was impossible until the
   * reply finished.
   */
  const stickRef = useRef(true);
  /** True when the reader has scrolled away from the live tail. */
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  /**
   * DOM window for very long transcripts: only the newest rows mount by
   * default (older ones load via the "show earlier" button), so a restored
   * marathon session does not lay out thousands of turns up front.
   */
  const [rowLimit, setRowLimit] = useState(150);
  const turnStartRef = useRef<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState<number | null>(null);
  const rowCache = useRef(new Map<string, TurnRow>());

  const registerRef = useCallback(
    (id: string, node: HTMLDivElement | null) => {
      if (node) messageRefs.current.set(id, node);
      else messageRefs.current.delete(id);
    },
    [],
  );

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const onScroll = () => {
      const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
      stickRef.current = gap < 80;
      setAwayFromBottom(gap > 160);
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, []);

  // Live turn clock for the working row; ticks only while a turn runs.
  useEffect(() => {
    if (!busy) {
      turnStartRef.current = null;
      setElapsedSec(null);
      return;
    }
    if (turnStartRef.current === null) turnStartRef.current = Date.now();
    const update = () => {
      if (turnStartRef.current !== null) {
        setElapsedSec(
          Math.max(0, Math.floor((Date.now() - turnStartRef.current) / 1000)),
        );
      }
    };
    update();
    const id = window.setInterval(update, 500);
    return () => window.clearInterval(id);
  }, [busy]);

  /**
   * One row per user prompt: everything after a user message belongs to
   * that prompt's turn until the next user message. Inside the turn, each
   * burst of steps between the agent's narrative texts forms its own
   * folded group (a phase of the task) with its own counts.
   */
  const rows = useMemo(() => {
    const out: RenderRow[] = [];
    let turn: TurnRow | null = null;
    let bucket: ActivityItem[] = [];
    let prompt = "";

    const startTurn = (message: ChatMessage) => {
      const row: TurnRow = {
        type: "turn",
        id: `turn-${message.id}`,
        time: message.time,
        parts: [],
        prompt,
      };
      out.push(row);
      turn = row;
      return row;
    };

    const flushActivity = () => {
      if (bucket.length === 0) return;
      const row = turn ?? startTurn(bucket[0]);
      // One group per work phase: a burst of steps ends where the agent's
      // next narrative text begins ("now I'll do X"), and the following
      // burst is its own folded group with its own counts.
      row.parts.push({
        type: "activity",
        id: `activity-${bucket[0].id}`,
        items: bucket,
      });
      bucket = [];
    };

    let lastDay: string | null = null;
    const dayOf = (at: number) => {
      const date = new Date(at);
      return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    };

    for (const message of messages) {
      if (message.at) {
        const day = dayOf(message.at);
        if (day !== lastDay) {
          flushActivity();
          turn = null;
          out.push({ type: "date", id: `date-${day}`, at: message.at });
          lastDay = day;
        }
      }
      if (
        message.kind === "reasoning" ||
        message.kind === "tool" ||
        message.kind === "edit"
      ) {
        if (!turn) {
          turn = startTurn(message);
        }
        bucket.push(message);
        continue;
      }

      if (message.kind === "assistant") {
        if (!message.text?.trim()) continue;
        if (!turn) {
          turn = startTurn(message);
        }
        flushActivity();
        turn.parts.push({ type: "text", message });
        continue;
      }

      if (message.kind === "user") {
        // A queued prompt is already in the list while the current turn still
        // streams. Keep the turn open so its remaining steps render above the
        // queued message instead of being split into a second block.
        if (message.queued) {
          out.push({ type: "user", message });
          continue;
        }
        flushActivity();
        turn = null;
        prompt = message.text ?? (message.textKey ? t(message.textKey) : "");
        out.push({ type: "user", message });
        continue;
      }

      // Errors and notices stay inside the turn they belong to, so a compaction
      // or subagent line does not split the transcript into new headers.
      if (turn) {
        flushActivity();
        if (message.kind === "error") {
          turn.parts.push({ type: "error", message });
        } else {
          turn.parts.push({ type: "notice", message });
        }
        continue;
      }

      out.push({ type: "message", message });
    }

    flushActivity();

    // Re-render only the turn that changed. A cached row is reused while all of
    // its message objects keep their identity, which is how the runtime updates
    // the transcript (only the touched message is replaced). Without this every
    // token rebuilt the whole list, including Markdown parsing for old replies.
    const cached = rowCache.current;
    const next = new Map<string, TurnRow>();
    const stable = out.map((row) => {
      if (row.type !== "turn") return row;
      const previous = cached.get(row.id);
      if (previous && sameTurn(previous, row)) {
        next.set(row.id, previous);
        return previous;
      }
      next.set(row.id, row);
      return row;
    });
    rowCache.current = next;
    return stable;
  }, [messages, t]);

  const visibleRows =
    rowLimit >= rows.length ? rows : rows.slice(rows.length - rowLimit);
  const hiddenRowCount = rows.length - visibleRows.length;

  /** The step the runtime is on right now, for the live status line. */
  const live = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (
        (message.kind === "reasoning" ||
          message.kind === "tool" ||
          message.kind === "edit") &&
        isLive(message)
      ) {
        return message;
      }
    }
    return null;
  }, [messages]);

  /** Only the most recent failure carries the retry action. */
  let lastErrorId: string | null = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].kind === "error") {
      lastErrorId = messages[index].id;
      break;
    }
  }

  let workingLabel = t("chat.working");
  let workingDetail: string | undefined;
  if (live?.kind === "tool") {
    workingLabel = t(
      live.status === "pending"
        ? "tool.action.waiting"
        : toolAction(live.toolName).liveKey,
    );
    workingDetail = live.detail ?? live.command;
  } else if (live?.kind === "reasoning") {
    workingLabel = t("reasoning.thinking");
  } else if (live?.kind === "edit") {
    workingLabel = t("edit.editing");
    workingDetail = live.spec.file;
  }

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return messages
      .filter((message) =>
        searchableText(message, t).toLowerCase().includes(needle),
      )
      .map((message) => message.id);
  }, [messages, query, t]);

  const activeId =
    matches.length === 0 ? null : matches[matchIndex % matches.length];

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    // A new user prompt always brings the view back; streamed tokens do not
    // steal the position while the user reads above.
    const last = messages[messages.length - 1];
    if (last?.kind === "user") {
      stickRef.current = true;
      setAwayFromBottom(false);
    }
    if (!stickRef.current) {
      // Content grew while the reader is away (streaming, restored history,
      // window expansion): the jump-to-latest button must reflect the gap
      // now, not only after the next scroll event.
      const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
      setAwayFromBottom(gap > 160);
      return;
    }
    node.scrollTop = node.scrollHeight;
    setAwayFromBottom(false);
  }, [messages]);

  useEffect(() => {
    setMatchIndex(0);
  }, [query]);

  useEffect(() => {
    if (!searchOpen) return;
    searchRef.current?.focus();
  }, [searchOpen]);

  // The pane header owns the search button, so listen for its request.
  useEffect(() => {
    const onSearch = (event: Event) => {
      const detail = (event as CustomEvent<{ paneId?: string }>).detail;
      if (detail?.paneId && detail.paneId !== paneId) return;
      setSearchOpen(true);
    };
    window.addEventListener("cersei:chat-search", onSearch);
    return () => window.removeEventListener("cersei:chat-search", onSearch);
  }, [paneId]);

  useEffect(() => {
    if (!activeId) return;
    if (!messageRefs.current.has(activeId)) {
      // The match sits outside the mounted window: mount everything, then
      // scroll once the rows exist.
      setRowLimit(Number.POSITIVE_INFINITY);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          messageRefs.current
            .get(activeId)
            ?.scrollIntoView({ block: "center", behavior: "smooth" });
        }),
      );
      return;
    }
    messageRefs.current
      .get(activeId)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [activeId]);

  const step = (delta: number) => {
    if (matches.length === 0) return;
    setMatchIndex((current) => {
      const next = current + delta;
      return (next + matches.length) % matches.length;
    });
  };

  const jumpToLatest = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    stickRef.current = true;
    setAwayFromBottom(false);
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }, []);

  /** Prepends the next older window of rows, keeping the scroll position. */
  const showEarlier = useCallback(() => {
    const node = scrollRef.current;
    const previousHeight = node?.scrollHeight ?? 0;
    stickRef.current = false;
    setRowLimit((current) => current + 150);
    if (!node) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        node.scrollTop += node.scrollHeight - previousHeight;
      }),
    );
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        className="scroll-fade relative min-h-0 flex-1 overflow-y-auto"
      >
        <div className="relative mx-auto w-full max-w-[768px] px-4 pb-10 pt-5 sm:px-6">
        {searchOpen ? (
          <div className="mb-4 flex items-center gap-1.5 rounded-md border border-border bg-card/70 px-2 py-1">
            <MagnifyingGlass className="size-3 shrink-0 text-muted-foreground" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  step(event.shiftKey ? -1 : 1);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setSearchOpen(false);
                  setQuery("");
                }
              }}
              placeholder={t("chat.searchPlaceholder")}
              dir="auto"
              className="min-w-0 flex-1 bg-transparent text-[calc(11.5px*var(--font-scale))] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <span className="shrink-0 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
              {query.trim()
                ? matches.length === 0
                  ? t("chat.searchEmpty")
                  : t("chat.searchCount", {
                      current: (matchIndex % matches.length) + 1,
                      total: matches.length,
                    })
                : ""}
            </span>
            <button
              type="button"
              onClick={() => step(-1)}
              disabled={matches.length === 0}
              aria-label="Previous match"
              className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <CaretDown className="size-3 rotate-180" />
            </button>
            <button
              type="button"
              onClick={() => step(1)}
              disabled={matches.length === 0}
              aria-label="Next match"
              className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <CaretDown className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchOpen(false);
                setQuery("");
              }}
              aria-label={t("chat.closeSearch")}
              className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-3" />
            </button>
          </div>
        ) : null}

        {messages.length === 0 ? (
          <div className="animate-rise flex min-h-[38vh] flex-col items-center justify-center py-6 text-center">
            <div className="grid size-10 place-items-center rounded-lg border border-border bg-foreground font-mono text-sm font-bold text-background">
              &gt;_
            </div>
            <h2 className="mt-4 text-[calc(15px*var(--font-scale))] font-semibold">{t("chat.newTitle")}</h2>
            <p className="mt-1.5 max-w-sm text-[calc(12.5px*var(--font-scale))] leading-6 text-muted-foreground">
              {t("chat.newDesc")}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
              {suggestions.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => onSuggestion(key)}
                  className="rounded-md border border-border bg-card/60 px-2.5 py-1.5 text-[calc(11px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {t(key)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4 pb-2">
            {hiddenRowCount > 0 ? (
              <button
                type="button"
                onClick={showEarlier}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border px-2 py-2 text-[calc(11px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:border-ring/50 hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ArrowUp weight="bold" className="size-3" />
                {t("chat.showEarlier", { count: hiddenRowCount })}
              </button>
            ) : null}
            {visibleRows.map((row) => {
              if (row.type === "date") {
                return <DateSeparator key={row.id} at={row.at} />;
              }
              if (row.type === "turn") {
                return (
                  <TurnBlock
                    key={row.id}
                    row={row}
                    agentLabel={agentLabel}
                    modelLabel={modelLabel}
                    registerRef={registerRef}
                    onRegenerate={onRegenerate}
                    onRetry={onRetry}
                    retryErrorId={lastErrorId}
                  />
                );
              }

              const { message } = row;
              const body =
                row.type === "user" ? (
                  <UserMessage message={row.message} />
                ) : message.kind === "error" ? (
                  <ErrorBlock
                    message={message}
                    onRetry={message.id === lastErrorId ? onRetry : undefined}
                  />
                ) : message.kind === "notice" ? (
                  <NoticeLine message={message} />
                ) : null;

              return (
                <div
                  key={message.id}
                  data-message-id={message.id}
                  ref={(node) => registerRef(message.id, node)}
                  className={cn(
                    "rounded-lg transition-shadow",
                    activeId === message.id &&
                      "ring-2 ring-amber-400/70 ring-offset-2 ring-offset-background",
                  )}
                >
                  {body}
                </div>
              );
            })}

            {busy && (!live || status) ? (
              <WorkingRow
                label={workingLabel}
                detail={workingDetail}
                status={status}
                elapsed={elapsedSec}
              />
            ) : null}

            {imageProgress !== null ? (
              <ImageGeneratingPlaceholder percent={imageProgress} />
            ) : null}
          </div>
        )}
        </div>
      </div>

      {awayFromBottom ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <button
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[calc(11px*var(--font-scale))] font-medium text-foreground shadow-md transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <ArrowDown weight="bold" className="size-3" />
            {t("chat.jumpToLatest")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function UserMessage({
  message,
}: {
  message: Extract<ChatMessage, { kind: "user" }>;
}) {
  const { t } = useI18n();
  return (
    <div className="animate-rise group flex w-full">
      {/* Physical right in both directions: own bubbles sit at the right
          edge (in RTL `ms-auto` would push to the far left instead). */}
      <div className="relative ml-auto w-fit max-w-[85%] rounded-xl bg-muted/55 px-3.5 py-2.5 ring-1 ring-inset ring-border/40">
      <span className="absolute end-2 top-2">
        <CopyMessageButton
          text={message.text ?? (message.textKey ? t(message.textKey) : "")}
        />
      </span>
      {message.queued ? (
        <div className="mb-1.5">
          <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1 py-px font-mono text-[calc(9.5px*var(--font-scale))] text-amber-700 dark:text-amber-400">
            {t("agent.queued")}
          </span>
        </div>
      ) : null}
      {message.attachments && message.attachments.length > 0 ? (
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {message.attachments.map((file) =>
              file.data && file.mime.startsWith("image/") ? (
                <img
                  key={`${file.name}-${file.mime}`}
                  src={`data:${file.mime};base64,${file.data}`}
                  alt={file.name}
                  title={file.name}
                  loading="lazy"
                  className="max-h-28 w-auto max-w-[180px] rounded-md border border-border object-cover"
                />
              ) : (
                <span
                  key={`${file.name}-${file.mime}`}
                  className="max-w-[220px] truncate rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[calc(9.5px*var(--font-scale))] text-muted-foreground"
                  dir="ltr"
                  title={file.name}
                >
                  {file.name}
                </span>
              ),
            )}
          </div>
        ) : null}
      <p
        dir="auto"
        className="whitespace-pre-line break-words text-[calc(13.5px*var(--font-scale))] leading-7 text-foreground"
      >
        {message.text ?? (message.textKey ? t(message.textKey) : "")}
      </p>
      </div>
    </div>
  );
}

function TurnBlockInner({
  row,
  agentLabel,
  modelLabel,
  registerRef,
  onRegenerate,
  onRetry,
  retryErrorId,
}: {
  row: TurnRow;
  agentLabel: string;
  modelLabel?: string;
  registerRef: (id: string, node: HTMLDivElement | null) => void;
  onRegenerate?: (prompt: string) => void;
  /** Resumable retry, shown only on the latest error event. */
  onRetry?: () => void;
  retryErrorId?: string | null;
}) {
  const { t } = useI18n();
  const textParts = row.parts.filter(
    (part): part is Extract<TurnPart, { type: "text" }> => part.type === "text",
  );
  const lastText = textParts[textParts.length - 1];
  const lastTextBody = lastText
    ? lastText.message.text ?? (lastText.message.textKey ? t(lastText.message.textKey) : "")
    : "";
  const showFooter = Boolean(lastText && !lastText.message.streaming && lastTextBody.trim());

  return (
    <div className="animate-rise group min-w-0">
      <div className="space-y-2">
        {row.parts.map((part) => {
          if (part.type === "activity") {
            return (
              <ActivityGroup
                key={part.id}
                items={part.items}
                registerRef={registerRef}
              />
            );
          }
          if (part.type === "notice") {
            return <NoticeLine key={part.message.id} message={part.message} />;
          }
          if (part.type === "error") {
            return (
              <ErrorBlock
                key={part.message.id}
                message={part.message}
                onRetry={
                  part.message.id === retryErrorId ? onRetry : undefined
                }
              />
            );
          }
          const text =
            part.message.text ??
            (part.message.textKey ? t(part.message.textKey) : "");
          return (
            <div
              key={part.message.id}
              data-message-id={part.message.id}
              ref={(node) => registerRef(part.message.id, node)}
            >
              <Markdown text={text} streaming={part.message.streaming} />
            </div>
          );
        })}
      </div>

      {showFooter && lastText ? (
        <MessageActions
          text={lastTextBody}
          agentLabel={lastText.message.agent ?? agentLabel}
          modelLabel={lastText.message.model ?? modelLabel}
          time={lastText.message.time}
          tokens={lastText.message.tokens}
          onRegenerate={
            onRegenerate && row.prompt
              ? () => onRegenerate(row.prompt)
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

/**
 * Memoised on `row`, which is only replaced when one of its messages actually
 * changed (see `sameTurn`). This keeps streaming a token from re-rendering
 * every earlier turn.
 */
const TurnBlock = memo(TurnBlockInner);
