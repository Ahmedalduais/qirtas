/**
 * Small Markdown parser for chat messages.
 *
 * A full CommonMark implementation would add ~50 kB to the bundle for syntax
 * the models rarely emit. This covers what agent answers actually use:
 * headings, paragraphs, fenced code, lists, quotes, tables, rules and inline
 * emphasis, code and links. Everything renders as React nodes, never HTML.
 */

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "del"; children: InlineNode[] }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "image"; href: string; alt: string };

export type Block =
  | { type: "paragraph"; text: string }
  | { type: "heading"; level: number; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "list"; ordered: boolean; start: number; items: string[] }
  | { type: "quote"; text: string }
  | { type: "hr" }
  | { type: "table"; header: string[]; rows: string[][] };

const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const RULE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const TABLE_DIVIDER = /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  let escaped = false;

  for (const char of trimmed) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const lang = fence[2].toLowerCase();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith(marker)) {
        body.push(lines[index]);
        index += 1;
      }
      // Skip the closing fence when present.
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", lang, code: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length,
        text: heading[2].trim(),
      });
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "hr" });
      index += 1;
      continue;
    }

    // A table needs a header row followed by a divider row.
    if (
      line.includes("|") &&
      index + 1 < lines.length &&
      TABLE_DIVIDER.test(lines[index + 1]) &&
      lines[index + 1].includes("-")
    ) {
      const header = splitRow(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
        rows.push(splitRow(lines[index]));
        index += 1;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length) {
        const match = QUOTE.exec(lines[index]);
        if (!match) break;
        quoted.push(match[1]);
        index += 1;
      }
      blocks.push({ type: "quote", text: quoted.join("\n") });
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet) {
      const items: string[] = [];
      while (index < lines.length) {
        const match = BULLET.exec(lines[index]);
        if (!match) break;
        items.push(match[1].trim());
        index += 1;
      }
      blocks.push({ type: "list", ordered: false, start: 1, items });
      continue;
    }

    const ordered = ORDERED.exec(line);
    if (ordered) {
      const start = Number(ordered[1]);
      const items: string[] = [];
      while (index < lines.length) {
        const match = ORDERED.exec(lines[index]);
        if (!match) break;
        items.push(match[2].trim());
        index += 1;
      }
      blocks.push({ type: "list", ordered: true, start, items });
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      if (!current.trim()) break;
      if (
        FENCE.test(current) ||
        HEADING.test(current) ||
        RULE.test(current) ||
        QUOTE.test(current) ||
        BULLET.test(current) ||
        ORDERED.test(current)
      ) {
        break;
      }
      paragraph.push(current.trim());
      index += 1;
    }
    blocks.push({ type: "paragraph", text: paragraph.join(" ") });
  }

  return blocks;
}

const INLINE_SOURCE = [
  "(?<code>`+)(?<codetext>[\\s\\S]*?)\\k<code>",
  "(?<strong>\\*\\*|__)(?<strongtext>[\\s\\S]+?)\\k<strong>",
  "(?<del>~~)(?<deltext>[\\s\\S]+?)\\k<del>",
  "(?<em>\\*|_)(?<emtext>[^*_\\n]+?)\\k<em>",
  "(?<image>!\\[)(?<alttext>[^\\]\\n]*)\\]\\((?<src>[^)\\s]+)\\)",
  "(?<link>\\[)(?<linktext>[^\\]\\n]*)\\]\\((?<href>[^)\\s]+)\\)",
].join("|");

/** Parses inline emphasis, code spans and links into a flat node tree. */
export function parseInline(source: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  // A fresh regex per call: the parser recurses into emphasis, and a shared
  // global regex would have its `lastIndex` reset by the nested call.
  const inline = new RegExp(INLINE_SOURCE, "g");
  let last = 0;

  for (let match = inline.exec(source); match; match = inline.exec(source)) {
    if (match.index > last) {
      nodes.push({ type: "text", text: source.slice(last, match.index) });
    }
    const groups = match.groups ?? {};

    if (groups.code) {
      nodes.push({ type: "code", text: groups.codetext ?? "" });
    } else if (groups.strong) {
      nodes.push({ type: "strong", children: parseInline(groups.strongtext ?? "") });
    } else if (groups.del) {
      nodes.push({ type: "del", children: parseInline(groups.deltext ?? "") });
    } else if (groups.em) {
      nodes.push({ type: "em", children: parseInline(groups.emtext ?? "") });
    } else if (groups.link) {
      nodes.push({
        type: "link",
        href: groups.href ?? "#",
        children: parseInline(groups.linktext ?? ""),
      });
    } else if (groups.image) {
      nodes.push({
        type: "image",
        href: groups.src ?? "",
        alt: groups.alttext ?? "",
      });
    }

    last = match.index + match[0].length;
    // Guard against a zero-length match, which would spin forever.
    if (match[0].length === 0) inline.lastIndex += 1;
  }

  if (last < source.length) {
    nodes.push({ type: "text", text: source.slice(last) });
  }

  return nodes;
}

/** Plain text of a message, used by the in-chat search. */
export function blocksToText(blocks: Block[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "paragraph":
        case "heading":
        case "quote":
          return block.text;
        case "code":
          return block.code;
        case "list":
          return block.items.join(" ");
        case "table":
          return [block.header.join(" "), ...block.rows.map((row) => row.join(" "))].join(" ");
        default:
          return "";
      }
    })
    .join("\n");
}
