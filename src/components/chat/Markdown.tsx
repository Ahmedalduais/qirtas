import { Fragment, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowSquareOut, Check, Copy, DownloadSimple, X } from "@phosphor-icons/react";
import { highlight } from "@/lib/highlight";
import { parseBlocks, parseInline, type InlineNode } from "@/lib/markdown";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

function Inline({
  nodes,
  onImageOpen,
}: {
  nodes: InlineNode[];
  /** Opens a chat image in the full-screen viewer. */
  onImageOpen?: (src: string, alt: string) => void;
}) {
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.type) {
          case "code":
            return (
              <code
                key={index}
                dir="ltr"
                className="rounded border border-border/60 bg-muted/60 px-1 py-px font-mono text-[0.88em] text-foreground"
              >
                {node.text}
              </code>
            );
          case "strong":
            return (
              <strong key={index} className="font-semibold text-foreground">
                <Inline nodes={node.children} onImageOpen={onImageOpen} />
              </strong>
            );
          case "em":
            return (
              <em key={index}>
                <Inline nodes={node.children} onImageOpen={onImageOpen} />
              </em>
            );
          case "del":
            return (
              <del key={index} className="text-muted-foreground">
                <Inline nodes={node.children} onImageOpen={onImageOpen} />
              </del>
            );
          case "link":
            return (
              <a
                key={index}
                href={node.href}
                target="_blank"
                rel="noreferrer noopener"
                className="text-sky-700 underline decoration-sky-500/40 underline-offset-2 hover:decoration-sky-500 dark:text-sky-400"
              >
                <Inline nodes={node.children} onImageOpen={onImageOpen} />
              </a>
            );
          case "image":
            return node.href ? (
              <span key={index} className="my-2 block first:mt-0 last:mb-0">
                <img
                  src={node.href}
                  alt={node.alt}
                  title={node.alt || undefined}
                  loading="lazy"
                  dir="ltr"
                  referrerPolicy="no-referrer"
                  onClick={() => onImageOpen?.(node.href, node.alt)}
                  onError={() =>
                    console.error(
                      "[image] failed to load (alt):",
                      node.alt,
                      "src kind:",
                      node.href.startsWith("data:")
                        ? `inline data URL (${node.href.length} chars)`
                        : node.href.split(/[?#]/)[0],
                    )
                  }
                  className="block max-h-[440px] w-auto max-w-full cursor-zoom-in rounded-lg border border-border/70 object-contain transition hover:brightness-105"
                />
              </span>
            ) : (
              <Fragment key={index} />
            );
          default:
            return <Fragment key={index}>{node.text}</Fragment>;
        }
      })}
    </>
  );
}

/** Download filename for a generated image: slug of the prompt + real ext. */
function imageFileName(src: string, alt: string): string {
  let ext = "png";
  const dataMime = /^data:image\/([a-z0-9.+-]+)/i.exec(src)?.[1];
  if (dataMime) {
    ext = dataMime === "jpeg" ? "jpg" : dataMime === "svg+xml" ? "svg" : dataMime;
  } else {
    const fromPath = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(src.split(/[?#]/)[0])?.[1];
    if (fromPath) ext = fromPath.toLowerCase();
  }
  const slug = alt
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "generated-image"}.${ext}`;
}

async function imageBlob(src: string): Promise<Blob> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.blob();
}

/** Saves a chat image to disk (data URLs become a blob first). */
async function saveChatImage(src: string, alt: string): Promise<boolean> {
  try {
    const blob = await imageBlob(src);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = imageFileName(src, alt);
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    window.open(src, "_blank", "noopener");
    return false;
  }
}

/** Opens a chat image in a new browser tab (blob URL for data: sources). */
async function openChatImageTab(src: string): Promise<void> {
  try {
    const blob = await imageBlob(src);
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank", "noopener");
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch {
    window.open(src, "_blank", "noopener");
  }
}

/**
 * Full-screen image viewer opened from a chat image: the picture at full
 * size with download / open-in-new-tab / close actions. Portal-rendered so
 * ancestor transforms (rise animations) cannot clip the fixed overlay.
 */
function ImageViewer({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  const { t } = useI18n();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const actionClass =
    "flex shrink-0 items-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-2.5 py-1.5 text-[calc(11px*var(--font-scale))] text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/60";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt || undefined}
      className="fixed inset-0 z-[85] flex flex-col bg-black/90 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex items-center gap-2 px-3 py-2"
        onClick={(event) => event.stopPropagation()}
      >
        <span
          dir="auto"
          title={alt || undefined}
          className="min-w-0 flex-1 truncate text-[calc(12px*var(--font-scale))] text-white/85"
        >
          {alt}
        </span>
        <button
          type="button"
          className={actionClass}
          onClick={async () => {
            if (await saveChatImage(src, alt)) toast.success(t("toast.downloaded"));
          }}
        >
          <DownloadSimple className="size-3.5" />
          {t("agent.imageDownload")}
        </button>
        <button
          type="button"
          className={actionClass}
          onClick={() => void openChatImageTab(src)}
        >
          <ArrowSquareOut className="size-3.5" />
          {t("agent.imageOpenTab")}
        </button>
        <button
          type="button"
          className={actionClass}
          aria-label={t("common.close")}
          title={t("common.close")}
          onClick={onClose}
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3 pt-0">
        <img
          src={src}
          alt={alt}
          dir="ltr"
          referrerPolicy="no-referrer"
          className="max-h-full max-w-full rounded-md object-contain"
          onClick={(event) => event.stopPropagation()}
        />
      </div>
    </div>,
    document.body,
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => highlight(code, lang), [code, lang]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard unavailable: the block stays selectable */
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border/70 bg-[var(--code-bg)]">
      <div className="flex items-center gap-2 border-b border-border/50 px-2.5 py-1">
        <span className="font-mono text-[calc(9px*var(--font-scale))] uppercase tracking-wider text-muted-foreground">
          {lang || t("chat.code")}
        </span>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={t("chat.copyCode")}
          className="ms-auto flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copied ? (
            <Check weight="bold" className="size-2.5" />
          ) : (
            <Copy className="size-2.5" />
          )}
          {copied ? t("chat.copied") : t("chat.copy")}
        </button>
      </div>
      <pre
        dir="ltr"
        className="overflow-x-auto px-2.5 py-2 text-[calc(11.5px*var(--font-scale))] leading-[calc(19px*var(--font-scale))] text-[var(--code-fg)]"
      >
        <code className="font-mono">
          {tokens.map((token, index) =>
            token.kind === "plain" ? (
              <Fragment key={index}>{token.text}</Fragment>
            ) : (
              <span key={index} className={cn("tok", `tok-${token.kind}`)}>
                {token.text}
              </span>
            ),
          )}
        </code>
      </pre>
    </div>
  );
}

type MarkdownProps = {
  text: string;
  /** Shows the blinking caret while the model is still writing. */
  streaming?: boolean;
};

export function Markdown({ text, streaming }: MarkdownProps) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const [viewer, setViewer] = useState<{ src: string; alt: string } | null>(null);
  const openImage = (src: string, alt: string) => setViewer({ src, alt });

  return (
    <div className="break-words text-[calc(13.5px*var(--font-scale))] leading-7 text-foreground">
      {blocks.map((block, index) => {
        switch (block.type) {
          case "heading": {
            const size =
              block.level <= 2
                ? "text-[calc(15px*var(--font-scale))]"
                : block.level === 3
                  ? "text-[calc(14px*var(--font-scale))]"
                  : "text-[calc(13px*var(--font-scale))]";
            return (
              <p
                key={index}
                dir="auto"
                className={cn(
                  "mt-3 mb-1 font-semibold text-foreground first:mt-0",
                  size,
                )}
              >
                <Inline nodes={parseInline(block.text)} onImageOpen={openImage} />
              </p>
            );
          }
          case "code":
            return <CodeBlock key={index} lang={block.lang} code={block.code} />;
          case "list": {
            const List = block.ordered ? "ol" : "ul";
            return (
              <List
                key={index}
                dir="auto"
                start={block.ordered ? block.start : undefined}
                className={cn(
                  "my-1.5 space-y-0.5 ps-5",
                  block.ordered ? "list-decimal" : "list-disc",
                )}
              >
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex} className="ps-0.5">
                    <Inline nodes={parseInline(item)} onImageOpen={openImage} />
                  </li>
                ))}
              </List>
            );
          }
          case "quote":
            return (
              <blockquote
                key={index}
                dir="auto"
                className="my-2 border-s-2 border-border ps-3 text-muted-foreground"
              >
                <Inline nodes={parseInline(block.text)} onImageOpen={openImage} />
              </blockquote>
            );
          case "table":
            return (
              <div key={index} className="my-2 overflow-x-auto">
                <table className="w-full border-collapse text-[calc(12px*var(--font-scale))]">
                  <thead>
                    <tr className="border-b border-border">
                      {block.header.map((cell, cellIndex) => (
                        <th
                          key={cellIndex}
                          className="px-2 py-1 text-start font-semibold text-foreground"
                        >
                          <Inline nodes={parseInline(cell)} onImageOpen={openImage} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className="border-b border-border/50">
                        {row.map((cell, cellIndex) => (
                          <td
                            key={cellIndex}
                            dir="auto"
                            className="px-2 py-1 align-top text-foreground/90"
                          >
                            <Inline nodes={parseInline(cell)} onImageOpen={openImage} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={index} className="my-3 border-border/70" />;
          default:
            return (
              <p key={index} dir="auto" className="my-1.5 first:mt-0 last:mb-0">
                <Inline nodes={parseInline(block.text)} onImageOpen={openImage} />
              </p>
            );
        }
      })}
      {streaming ? (
        <span
          aria-hidden="true"
          className="ms-0.5 inline-block h-3.5 w-[3px] animate-pulse rounded-sm bg-foreground/60 align-middle"
        />
      ) : null}
      {viewer ? (
        <ImageViewer
          src={viewer.src}
          alt={viewer.alt}
          onClose={() => setViewer(null)}
        />
      ) : null}
    </div>
  );
}
