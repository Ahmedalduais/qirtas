/**
 * Tiny syntax highlighter for chat code blocks.
 *
 * It is intentionally not a parser: comments, strings, numbers and keywords
 * cover most of what makes code readable, and a wrong guess only costs a
 * colour. Unknown languages fall back to plain text.
 */

export type TokenKind =
  | "plain"
  | "comment"
  | "string"
  | "number"
  | "keyword"
  | "type"
  | "function"
  | "meta";

export type Token = { text: string; kind: TokenKind };

const KEYWORDS: Record<string, string[]> = {
  c: [
    "auto", "break", "case", "const", "continue", "default", "do", "else",
    "enum", "extern", "for", "goto", "if", "inline", "register", "restrict",
    "return", "sizeof", "static", "struct", "switch", "typedef", "union",
    "volatile", "while", "class", "namespace", "template", "typename",
    "public", "private", "protected", "virtual", "override", "using", "new",
    "delete", "nullptr", "true", "false", "this", "operator", "friend",
  ],
  js: [
    "const", "let", "var", "function", "return", "if", "else", "for", "while",
    "do", "switch", "case", "break", "continue", "new", "delete", "typeof",
    "instanceof", "in", "of", "class", "extends", "super", "this", "import",
    "export", "from", "default", "async", "await", "try", "catch", "finally",
    "throw", "yield", "static", "get", "set", "true", "false", "null",
    "undefined", "interface", "type", "enum", "implements", "readonly",
    "public", "private", "protected", "declare", "namespace", "as", "satisfies",
    "keyof", "infer", "void", "never", "unknown", "any", "string", "number",
    "boolean", "object", "symbol", "bigint",
  ],
  rust: [
    "as", "async", "await", "break", "const", "continue", "crate", "dyn",
    "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let",
    "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self",
    "Self", "static", "struct", "super", "trait", "true", "type", "unsafe",
    "use", "where", "while", "union", "macro_rules", "unsized", "virtual",
    "yield", "try", "abstract", "become", "box", "do", "final", "override",
    "priv", "typeof",
  ],
  go: [
    "break", "case", "chan", "const", "continue", "default", "defer", "else",
    "fallthrough", "for", "func", "go", "goto", "if", "import", "interface",
    "map", "package", "range", "return", "select", "struct", "switch", "type",
    "var", "true", "false", "nil", "iota",
  ],
  java: [
    "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char",
    "class", "const", "continue", "default", "do", "double", "else", "enum",
    "extends", "final", "finally", "float", "for", "if", "implements",
    "import", "instanceof", "int", "interface", "long", "native", "new",
    "package", "private", "protected", "public", "return", "short", "static",
    "strictfp", "super", "switch", "synchronized", "this", "throw", "throws",
    "transient", "try", "void", "volatile", "while", "true", "false", "null",
    "record", "sealed", "permits", "var",
  ],
  python: [
    "and", "as", "assert", "async", "await", "break", "class", "continue",
    "def", "del", "elif", "else", "except", "False", "finally", "for", "from",
    "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not",
    "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
    "match", "case",
  ],
  bash: [
    "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
    "case", "esac", "function", "in", "select", "time", "export", "local",
    "readonly", "return", "exit", "set", "unset", "shift", "source", "alias",
  ],
  powershell: [
    "if", "else", "elseif", "foreach", "for", "while", "do", "until", "switch",
    "function", "filter", "param", "begin", "process", "end", "try", "catch",
    "finally", "throw", "return", "break", "continue", "class", "enum", "using",
    "in", "not", "and", "or", "true", "false", "null",
  ],
  sql: [
    "select", "from", "where", "insert", "into", "values", "update", "set",
    "delete", "create", "alter", "drop", "table", "index", "view", "join",
    "inner", "left", "right", "full", "outer", "on", "group", "by", "order",
    "having", "limit", "offset", "union", "all", "distinct", "as", "and", "or",
    "not", "null", "is", "in", "between", "like", "exists", "case", "when",
    "then", "else", "end", "primary", "key", "foreign", "references", "default",
    "constraint", "with", "returning", "begin", "commit", "rollback",
  ],
  json: ["true", "false", "null"],
  yaml: ["true", "false", "null", "yes", "no", "on", "off"],
  toml: ["true", "false"],
  css: [
    "important", "inherit", "initial", "unset", "revert", "auto", "none",
    "block", "inline", "flex", "grid", "absolute", "relative", "fixed",
    "sticky", "hidden", "solid", "dashed", "transparent", "currentColor",
  ],
  html: [],
  xml: [],
  diff: [],
  text: [],
  plain: [],
};

const TYPES = new Set([
  "String", "Number", "Boolean", "Object", "Array", "Promise", "Map", "Set",
  "Date", "Error", "RegExp", "JSON", "Math", "Symbol", "BigInt", "Uint8Array",
  "Option", "Result", "Vec", "HashMap", "HashSet", "Box", "Arc", "Rc", "Cow",
  "String", "usize", "isize", "u8", "u16", "u32", "u64", "u128", "i8", "i16",
  "i32", "i64", "i128", "f32", "f64", "bool", "char", "str", "Self",
]);

const ALIASES: Record<string, string> = {
  ts: "js", tsx: "js", js: "js", jsx: "js", mjs: "js", cjs: "js",
  javascript: "js", typescript: "js",
  rs: "rust", rust: "rust",
  py: "python", python: "python",
  sh: "bash", bash: "bash", shell: "bash", zsh: "bash",
  ps1: "powershell", powershell: "powershell", pwsh: "powershell",
  yml: "yaml", yaml: "yaml", toml: "toml",
  json: "json", jsonc: "json",
  sql: "sql",
  go: "go", golang: "go",
  java: "java", kt: "java", kotlin: "java",
  c: "c", h: "c", cpp: "c", "c++": "c", cc: "c", hpp: "c", cs: "c", csharp: "c",
  css: "css", scss: "css", less: "css",
  html: "html", htm: "html", xml: "html", svg: "html", vue: "html",
  diff: "diff", patch: "diff",
};

function family(lang: string): string {
  return ALIASES[lang.toLowerCase()] ?? "text";
}

function keywordsFor(familyName: string): Set<string> {
  return new Set(KEYWORDS[familyName] ?? []);
}

/** Sticky match helper: only matches at exactly `index`. */
function at(re: RegExp, text: string, index: number): string | null {
  re.lastIndex = index;
  const match = re.exec(text);
  return match && match.index === index ? match[0] : null;
}

const LINE_COMMENT = /\/\/[^\n]*/y;
const HASH_COMMENT = /#[^\n]*/y;
const DASH_COMMENT = /--[^\n]*/y;
const BLOCK_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/y;
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/y;
const DOUBLE_STRING = /"(?:[^"\\\n]|\\.)*(?:"|$)/y;
const SINGLE_STRING = /'(?:[^'\\\n]|\\.)*(?:'|$)/y;
const BACKTICK_STRING = /`(?:[^`\\]|\\.)*(?:`|$)/y;
const TRIPLE_DOUBLE = /"""[\s\S]*?(?:"""|$)/y;
const TRIPLE_SINGLE = /'''[\s\S]*?(?:'''|$)/y;
const NUMBER = /(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z]{1,3})?/y;
const IDENT = /[A-Za-z_$][\w$]*/y;
const TAG = /<\/?[A-Za-z][\w:-]*/y;
const YAML_KEY = /^[ \t]*[\w.-]+(?=\s*:)/my;

function push(tokens: Token[], text: string, kind: TokenKind) {
  if (!text) return;
  const previous = tokens[tokens.length - 1];
  if (previous && previous.kind === kind) {
    previous.text += text;
    return;
  }
  tokens.push({ text, kind });
}

/** Splits `code` into coloured tokens for the given fence language. */
export function highlight(code: string, lang: string): Token[] {
  const fam = family(lang);
  if (fam === "text") return [{ text: code, kind: "plain" }];

  if (fam === "diff") {
    return code.split("\n").flatMap<Token>((line, index, all) => {
      const kind: TokenKind = line.startsWith("+")
        ? "string"
        : line.startsWith("-")
          ? "comment"
          : line.startsWith("@@")
            ? "meta"
            : "plain";
      const tokens: Token[] = [{ text: line, kind }];
      if (index < all.length - 1) tokens.push({ text: "\n", kind: "plain" });
      return tokens;
    });
  }

  const keywords = keywordsFor(fam);
  const tokens: Token[] = [];
  let index = 0;

  while (index < code.length) {
    const char = code[index];
    let matched: string | null = null;
    let kind: TokenKind = "plain";

    if (fam === "html") {
      if (char === "<") {
        if ((matched = at(HTML_COMMENT, code, index))) kind = "comment";
        else if ((matched = at(TAG, code, index))) kind = "keyword";
      }
    } else if (fam === "python") {
      if (char === "#") {
        matched = at(HASH_COMMENT, code, index);
        kind = "comment";
      } else if (code.startsWith('"""', index)) {
        matched = at(TRIPLE_DOUBLE, code, index);
        kind = "string";
      } else if (code.startsWith("'''", index)) {
        matched = at(TRIPLE_SINGLE, code, index);
        kind = "string";
      }
    } else if (fam === "bash" || fam === "powershell" || fam === "yaml" || fam === "toml") {
      if (char === "#") {
        matched = at(HASH_COMMENT, code, index);
        kind = "comment";
      }
    } else if (fam === "sql") {
      if (code.startsWith("--", index)) {
        matched = at(DASH_COMMENT, code, index);
        kind = "comment";
      } else if (code.startsWith("/*", index)) {
        matched = at(BLOCK_COMMENT, code, index);
        kind = "comment";
      }
    } else if (fam !== "json" && code.startsWith("//", index)) {
      matched = at(LINE_COMMENT, code, index);
      kind = "comment";
    }

    if (!matched && fam !== "json" && fam !== "yaml" && fam !== "toml" && code.startsWith("/*", index)) {
      matched = at(BLOCK_COMMENT, code, index);
      kind = "comment";
    }

    if (!matched && char === '"') {
      matched = at(DOUBLE_STRING, code, index);
      kind = "string";
    }
    if (!matched && char === "'") {
      matched = at(SINGLE_STRING, code, index);
      kind = "string";
    }
    if (!matched && char === "`" && (fam === "js" || fam === "rust")) {
      matched = at(BACKTICK_STRING, code, index);
      kind = "string";
    }

    if (!matched && /[0-9]/.test(char)) {
      matched = at(NUMBER, code, index);
      kind = "number";
    }

    if (!matched && (fam === "yaml" || fam === "toml")) {
      matched = at(YAML_KEY, code, index);
      if (matched) {
        // Include only the key text; the regex lookahead stops before ':'.
        push(tokens, matched, "meta");
        index += matched.length;
        continue;
      }
    }

    if (!matched && /[A-Za-z_$]/.test(char)) {
      matched = at(IDENT, code, index);
      if (matched) {
        const lower = matched.toLowerCase();
        const after = code.slice(index + matched.length);
        if (keywords.has(matched) || keywords.has(lower)) kind = "keyword";
        else if (TYPES.has(matched)) kind = "type";
        else if (/^\s*\(/.test(after)) kind = "function";
        else if (fam === "json") kind = "plain";
        else if (/^[A-Z]/.test(matched) && fam !== "css") kind = "type";
        else kind = "plain";
      }
    }

    if (matched) {
      push(tokens, matched, kind);
      index += matched.length;
      continue;
    }

    push(tokens, char, "plain");
    index += 1;
  }

  return tokens;
}
