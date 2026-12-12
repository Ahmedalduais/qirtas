/**
 * Tears down a terminal session without making the app shell depend on xterm.
 * The dynamic import resolves from the already-loaded terminal chunk whenever a
 * terminal pane existed, so the actual dispose stays synchronous.
 */
export function disposeTerminal(id: string) {
  void import("@/lib/terminal")
    .then(({ disposeTerminalSession }) => disposeTerminalSession(id))
    .catch(() => {});
}
