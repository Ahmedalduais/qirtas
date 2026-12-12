import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * Lightweight terminal bridge.
 *
 * Keep this module free of xterm imports: the app shell needs the Tauri
 * commands and the native-platform flag on startup, while the terminal UI
 * itself is loaded lazily.
 */

export type TerminalStatus =
  | "connecting"
  | "ready"
  | "exited"
  | "error"
  | "unsupported";

type OutputPayload = { id: string; data: string };
type ExitPayload = { id: string };

export const isNativeTerminal =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// Ids are tracked here rather than in the xterm module so startup cleanup can
// run without loading the terminal UI bundle.
const liveTerminalIds = new Set<string>();

export function markTerminalLive(id: string) {
  liveTerminalIds.add(id);
}

export function markTerminalClosed(id: string) {
  liveTerminalIds.delete(id);
}

export function listCachedTerminalIds() {
  return [...liveTerminalIds];
}

async function call<T>(command: string, args: Record<string, unknown>) {
  if (!isNativeTerminal) throw new Error("unsupported");
  return invoke<T>(command, args);
}

export function terminalOpen(
  id: string,
  cwd: string,
  shell: string | undefined,
  cols: number,
  rows: number,
) {
  return call<void>("terminal_open", { id, cwd, shell, cols, rows });
}

export function terminalWrite(id: string, data: string) {
  return call<void>("terminal_write", { id, data });
}

export function terminalResize(id: string, cols: number, rows: number) {
  return call<void>("terminal_resize", { id, cols, rows });
}

export function terminalClose(id: string) {
  return call<void>("terminal_close", { id });
}

export function terminalPrune(keep: string[]) {
  return call<void>("terminal_prune", { keep });
}

async function subscribe<T>(
  name: string,
  id: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  return listen<T>(name, (event) => {
    if (event.payload && (event.payload as { id?: string }).id === id) {
      handler(event.payload);
    }
  });
}

export function onTerminalOutput(id: string, handler: (data: string) => void) {
  return subscribe<OutputPayload>("terminal://output", id, (payload) =>
    handler(payload.data),
  );
}

export function onTerminalExit(id: string, handler: () => void) {
  return subscribe<ExitPayload>("terminal://exit", id, () => handler());
}
