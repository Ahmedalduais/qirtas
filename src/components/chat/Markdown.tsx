import { Fragment, useMemo, useState } from "react";
import { Check, Copy } from "@phosphor-icons/react";
import { highlight } from "@/lib/highlight";
import { parseBlocks, parseInline, type InlineNode } from "@/lib/markdown";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

function Inline({ nodes }: { nodes: InlineNode[] }) {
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
                <Inline nodes={node.children} />
              </strong>
            );
          case "em":
            return (
              <em key={index}>
                <Inline nodes={node.children} />
              </em>
            );
          case "del":
            return (
              <del key={index} className="text-muted-foreground">
                <Inline nodes={node.children} />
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
                <Inline nodes={node.children} />
              </a>
            );
          default:
            return <Fragment key={index}>{node.text}</Fragment>;
        }
      })}
    </>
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
                <Inline nodes={parseInline(block.text)} />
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
                    <Inline nodes={parseInline(item)} />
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
                <Inline nodes={parseInline(block.text)} />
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
                          <Inline nodes={parseInline(cell)} />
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
                            <Inline nodes={parseInline(cell)} />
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
                <Inline nodes={parseInline(block.text)} />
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
    </div>
  );
}
