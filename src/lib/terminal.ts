import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  isNativeTerminal,
  markTerminalClosed,
  markTerminalLive,
  onTerminalExit,
  onTerminalOutput,
  terminalClose,
  terminalOpen,
  terminalResize,
  terminalWrite,
  type TerminalStatus,
} from "@/lib/terminal-api";
import { FONT_STACKS, type FontFamily } from "@/lib/settings";
import type { Theme } from "@/lib/theme";

export type { TerminalStatus } from "@/lib/terminal-api";

const PALETTES: Record<Theme, ITheme> = {
  dark: {
    background: "#141517",
    foreground: "#e4e4e7",
    cursor: "#e4e4e7",
    cursorAccent: "#141517",
    selectionBackground: "#3f4451",
    black: "#1f2126",
    red: "#ff7b72",
    green: "#3fb950",
    yellow: "#d29922",
    blue: "#58a6ff",
    magenta: "#bc8cff",
    cyan: "#39c5cf",
    white: "#b1bac4",
    brightBlack: "#6e7681",
    brightRed: "#ffa198",
    brightGreen: "#56d364",
    brightYellow: "#e3b341",
    brightBlue: "#79c0ff",
    brightMagenta: "#d2a8ff",
    brightCyan: "#56d4dd",
    brightWhite: "#f0f6fc",
  },
  light: {
    background: "#f7f7f9",
    foreground: "#24292f",
    cursor: "#24292f",
    cursorAccent: "#f7f7f9",
    selectionBackground: "#cfd7e3",
    black: "#24292f",
    red: "#cf222e",
    green: "#116329",
    yellow: "#7d4e00",
    blue: "#0969da",
    magenta: "#8250df",
    cyan: "#1b7c83",
    white: "#6e7781",
    brightBlack: "#57606a",
    brightRed: "#a40e26",
    brightGreen: "#1a7f37",
    brightYellow: "#633c01",
    brightBlue: "#218bff",
    brightMagenta: "#a475f9",
    brightCyan: "#3192aa",
    brightWhite: "#8c959f",
  },
};

export type TerminalPreferences = {
  fontFamily: FontFamily;
  fontSize: number;
  theme: Theme;
  /** Empty string selects the platform default shell. */
  shell?: string;
  copyOnSelect?: boolean;
  rightClickPaste?: boolean;
};

type Session = {
  id: string;
  term: Terminal;
  fit: FitAddon;
  host: HTMLDivElement;
  opened: boolean;
  status: TerminalStatus;
  cwd: string;
  prefs: TerminalPreferences;
  statusHandlers: Set<(status: TerminalStatus) => void>;
  unlisteners: UnlistenFn[];
  disposers: (() => void)[];
};

const sessions = new Map<string, Session>();

export function terminalFontStack(family: FontFamily) {
  const stack = FONT_STACKS[family] ?? FONT_STACKS.jetbrains;
  return `${stack}, "JetBrains Mono", ui-monospace, monospace`;
}

function applyPreferences(session: Session, prefs: TerminalPreferences) {
  session.prefs = prefs;
  session.term.options.theme = PALETTES[prefs.theme];
  session.term.options.fontFamily = terminalFontStack(prefs.fontFamily);
  session.term.options.fontSize = Math.max(8, Math.round(prefs.fontSize));
}

async function copySelection(session: Session) {
  const text = session.term.getSelection();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* clipboard blocked by the webview */
  }
}

async function pasteClipboard(session: Session) {
  try {
    const text = await navigator.clipboard.readText();
    if (text) await terminalWrite(session.id, text);
  } catch {
    /* clipboard blocked by the webview */
  }
}

function setStatus(session: Session, status: TerminalStatus) {
  if (session.status === status) return;
  session.status = status;
  for (const handler of session.statusHandlers) handler(status);
}

function makeSession(
  id: string,
  cwd: string,
  prefs: TerminalPreferences,
): Session {
  const term = new Terminal({
    allowTransparency: true,
    convertEol: false,
    cursorBlink: true,
    cursorStyle: "bar",
    fontFamily: terminalFontStack(prefs.fontFamily),
    fontSize: Math.max(8, Math.round(prefs.fontSize)),
    lineHeight: 1.28,
    scrollback: 8000,
    theme: PALETTES[prefs.theme],
    macOptionIsMeta: true,
  });

  const fit = new FitAddon();
  term.loadAddon(fit);

  const host = document.createElement("div");
  host.className = "h-full w-full";
  host.dir = "ltr";

  const session: Session = {
    id,
    term,
    fit,
    host,
    opened: false,
    status: isNativeTerminal ? "connecting" : "unsupported",
    cwd,
    prefs,
    statusHandlers: new Set(),
    unlisteners: [],
    disposers: [],
  };

  const onContextMenu = (event: MouseEvent) => {
    if (!session.prefs.rightClickPaste) return;
    event.preventDefault();
    void pasteClipboard(session);
  };
  const onMouseUp = () => {
    if (session.prefs.copyOnSelect) void copySelection(session);
  };
  host.addEventListener("contextmenu", onContextMenu);
  host.addEventListener("mouseup", onMouseUp);
  session.disposers.push(() => {
    host.removeEventListener("contextmenu", onContextMenu);
    host.removeEventListener("mouseup", onMouseUp);
  });

  const keyHandler = term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown") return true;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod || !event.shiftKey) return true;
    const key = event.key.toLowerCase();
    if (key === "c") {
      void copySelection(session);
      return false;
    }
    if (key === "v") {
      void pasteClipboard(session);
      return false;
    }
    return true;
  });
  void keyHandler;

  const dataDisposable = term.onData((data) => {
    void terminalWrite(id, data).catch(() => {});
  });
  session.disposers.push(() => dataDisposable.dispose());

  sessions.set(id, session);
  markTerminalLive(id);
  return session;
}

export function ensureTerminalSession(
  id: string,
  cwd: string,
  prefs: TerminalPreferences,
) {
  return sessions.get(id) ?? makeSession(id, cwd, prefs);
}

export function setTerminalPreferences(
  id: string,
  prefs: TerminalPreferences,
) {
  const session = sessions.get(id);
  if (session) applyPreferences(session, prefs);
}

export function onTerminalStatus(
  id: string,
  handler: (status: TerminalStatus) => void,
) {
  const session = sessions.get(id);
  if (!session) return () => {};
  session.statusHandlers.add(handler);
  handler(session.status);
  return () => {
    session.statusHandlers.delete(handler);
  };
}

export async function startTerminalSession(id: string) {
  const session = sessions.get(id);
  if (!session || session.opened) return;
  session.opened = true;

  session.term.open(session.host);
  session.fit.fit();

  if (!isNativeTerminal) {
    setStatus(session, "unsupported");
    return;
  }

  try {
    const [offOutput, offExit] = await Promise.all([
      onTerminalOutput(id, (data) => session.term.write(data)),
      onTerminalExit(id, () => {
        session.term.write("\r\n\x1b[2m[process exited]\x1b[0m\r\n");
        setStatus(session, "exited");
      }),
    ]);
    session.unlisteners.push(offOutput, offExit);

    await terminalOpen(
      id,
      session.cwd,
      session.prefs.shell || undefined,
      session.term.cols,
      session.term.rows,
    );
    setStatus(session, "ready");
    if (session.host.offsetParent !== null) session.term.focus();
  } catch (error) {
    setStatus(session, "error");
    const message = error instanceof Error ? error.message : String(error);
    session.term.write(`\r\n\x1b[31m${message}\x1b[0m\r\n`);
  }
}

export function fitTerminalSession(id: string) {
  const session = sessions.get(id);
  if (!session || !session.opened) return;
  try {
    session.fit.fit();
  } catch {
    /* container hidden */
  }
}

export function resizeTerminalSession(id: string) {
  const session = sessions.get(id);
  if (!session || !session.opened) return;
  void terminalResize(id, session.term.cols, session.term.rows).catch(() => {});
}

export function clearTerminalSession(id: string) {
  const session = sessions.get(id);
  if (!session) return;
  session.term.clear();
  session.term.scrollToBottom();
  session.term.focus();
}

export function disposeTerminalSession(id: string) {
  const session = sessions.get(id);
  if (!session) return;
  sessions.delete(id);
  markTerminalClosed(id);

  for (const unlisten of session.unlisteners) unlisten();
  for (const dispose of session.disposers) dispose();
  session.host.remove();

  if (session.opened) void terminalClose(id).catch(() => {});
  session.term.dispose();
}
