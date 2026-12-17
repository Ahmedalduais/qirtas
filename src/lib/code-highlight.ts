/**
 * Lazy syntax colouring for the file viewer and the before/after diff.
 *
 * highlight.js is heavy enough that it must not enter the main bundle: the
 * configured instance lives in hljs-setup.ts and is fetched through a dynamic
 * import the first time a supported file is shown. Its HTML output is then
 * converted back into plain text segments so React rendering stays safe
 * (no dangerouslySetInnerHTML) and line-based layouts keep working.
 */
import type { HljsApi } from "highlight.js/lib/core";

export type CodeSegment = {
  text: string;
  /** highlight.js class list, e.g. "hljs-keyword"; undefined for plain text. */
  className?: string;
};

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  rs: "rust",
  py: "python",
  pyw: "python",
  go: "go",
  java: "java",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ps1: "powershell",
  psm1: "powershell",
  sql: "sql",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  xml: "xml",
  html: "xml",
  htm: "xml",
  svg: "xml",
  vue: "xml",
  css: "css",
  scss: "css",
  less: "css",
  md: "markdown",
  markdown: "markdown",
};

/** highlight.js language for a file path, or null when unsupported. */
export function hljsLanguageForPath(path: string): string | null {
  const base = path.split(/[\\/]/).pop() ?? path;
  const lower = base.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (!lower.includes(".")) return null;
  const extension = lower.split(".").pop() ?? "";
  return LANGUAGE_BY_EXTENSION[extension] ?? null;
}

let highlighterPromise: Promise<HljsApi | null> | null = null;

/** Loads (once) the lazily bundled highlight.js instance. */
export function loadHighlighter(): Promise<HljsApi | null> {
  if (!highlighterPromise) {
    highlighterPromise = import("./hljs-setup")
      .then((module) => module.default as unknown as HljsApi)
      .catch(() => null);
  }
  return highlighterPromise;
}

/** Converts highlight.js HTML output back into text segments. */
function segmentsFromHtml(html: string): CodeSegment[] {
  const root = document.createElement("div");
  root.innerHTML = html;
  const segments: CodeSegment[] = [];

  const walk = (node: Node, className: string | undefined) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent) segments.push({ text: node.textContent, className });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const childClass =
      element.tagName === "SPAN" && element.className
        ? element.className
        : className;
    element.childNodes.forEach((child) => walk(child, childClass));
  };

  root.childNodes.forEach((child) => walk(child, undefined));
  return segments;
}

/** Colours one chunk of code; returns null when the language is unsupported. */
export function highlightSegments(
  code: string,
  language: string,
  hljs: HljsApi,
): CodeSegment[] | null {
  if (!code || !hljs.getLanguage(language)) return null;
  try {
    const { value } = hljs.highlight(code, { language });
    return segmentsFromHtml(value);
  } catch {
    return null;
  }
}

/** Splits coloured segments into lines at embedded newlines. */
export function splitSegmentsToLines(segments: CodeSegment[]): CodeSegment[][] {
  const lines: CodeSegment[][] = [[]];
  for (const segment of segments) {
    const parts = segment.text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, className: segment.className });
    });
  }
  return lines;
}

/** Colours a whole file into per-line segments (multi-line tokens intact). */
export function highlightLines(
  code: string,
  language: string,
  hljs: HljsApi,
): CodeSegment[][] | null {
  const segments = highlightSegments(code, language, hljs);
  return segments ? splitSegmentsToLines(segments) : null;
}
