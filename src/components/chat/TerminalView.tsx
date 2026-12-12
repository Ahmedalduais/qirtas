import { useEffect, useMemo, useRef, useState } from "react";
import { TerminalWindow } from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { usePreferences } from "@/lib/preferences";
import {
  clearTerminalSession,
  ensureTerminalSession,
  fitTerminalSession,
  onTerminalStatus,
  resizeTerminalSession,
  setTerminalPreferences,
  startTerminalSession,
} from "@/lib/terminal";
import { isNativeTerminal, type TerminalStatus } from "@/lib/terminal-api";
import "@xterm/xterm/css/xterm.css";

const STATUS_KEYS: Record<TerminalStatus, TKey> = {
  ready: "terminal.status.ready",
  connecting: "terminal.status.connecting",
  exited: "terminal.status.exited",
  error: "terminal.status.error",
  unsupported: "terminal.status.unsupported",
};

type TerminalViewProps = {
  /** Stable pane id; also the PTY session id. */
  sessionId: string;
  title: string;
  workspacePath: string;
  /** When false the pane bar above supplies the title and actions. */
  chrome?: boolean;
  /** Increment to clear the buffer from an external bar. */
  clearSignal?: number;
  onStatus?: (status: TerminalStatus) => void;
};

export function TerminalView({
  sessionId,
  title,
  workspacePath,
  chrome = true,
  clearSignal = 0,
  onStatus,
}: TerminalViewProps) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const { terminal } = usePreferences();

  const containerRef = useRef<HTMLDivElement>(null);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const [status, setStatus] = useState<TerminalStatus>(
    isNativeTerminal ? "connecting" : "unsupported",
  );

  const preferences = useMemo(
    () => ({
      fontFamily: terminal.fontFamily,
      fontSize: terminal.fontSize,
      theme,
      shell: terminal.shell,
      copyOnSelect: terminal.copyOnSelect,
      rightClickPaste: terminal.rightClickPaste,
    }),
    [
      terminal.fontFamily,
      terminal.fontSize,
      terminal.shell,
      terminal.copyOnSelect,
      terminal.rightClickPaste,
      theme,
    ],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isNativeTerminal) return;

    const session = ensureTerminalSession(
      sessionId,
      workspacePath,
      preferences,
    );
    if (session.host.parentElement !== container) {
      container.appendChild(session.host);
    }

    const offStatus = onTerminalStatus(sessionId, (next) => {
      setStatus(next);
      onStatusRef.current?.(next);
    });

    void startTerminalSession(sessionId);

    const syncSize = () => {
      fitTerminalSession(sessionId);
      resizeTerminalSession(sessionId);
    };

    const frame = requestAnimationFrame(syncSize);
    const observer = new ResizeObserver(() => syncSize());
    observer.observe(container);
    window.addEventListener("resize", syncSize);

    const focus = () => session.term.focus();
    container.addEventListener("pointerdown", focus);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", syncSize);
      container.removeEventListener("pointerdown", focus);
      offStatus();
      // Detach without disposing: the session survives pane moves and remounts.
      if (session.host.parentElement === container) {
        container.removeChild(session.host);
      }
    };
    // `preferences` is applied by the effect below; adding it here would
    // detach and re-open the terminal on every font change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, workspacePath]);

  useEffect(() => {
    if (!isNativeTerminal) return;
    setTerminalPreferences(sessionId, preferences);
    fitTerminalSession(sessionId);
    resizeTerminalSession(sessionId);
  }, [sessionId, preferences]);

  useEffect(() => {
    if (clearSignal > 0) clearTerminalSession(sessionId);
  }, [clearSignal, sessionId]);

  return (
    <div
      className="terminal-surface relative flex min-h-0 flex-1 flex-col"
      dir="ltr"
    >
      {chrome ? (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--term-border)] bg-card/40 px-3">
          <TerminalWindow
            weight="regular"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate text-[calc(11.5px*var(--font-scale))] font-medium">
            {title}
          </span>
          <span className="ms-auto flex shrink-0 items-center gap-1.5 font-mono text-[calc(9px*var(--font-scale))] text-muted-foreground">
            <span
              className={
                status === "ready"
                  ? "size-1.5 rounded-full bg-emerald-500"
                  : status === "connecting"
                    ? "size-1.5 rounded-full bg-amber-500"
                    : status === "exited" || status === "error"
                      ? "size-1.5 rounded-full bg-rose-500"
                      : "size-1.5 rounded-full bg-muted-foreground/50"
              }
            />
            {t(STATUS_KEYS[status])}
          </span>
          <button
            type="button"
            onClick={() => clearTerminalSession(sessionId)}
            className="h-6 shrink-0 rounded-md border border-border/80 bg-background px-1.5 text-[calc(10px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("terminal.clear")}
          </button>
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 overflow-hidden px-2 py-1.5"
      />

      {status === "unsupported" ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[var(--term-bg)] px-6 text-center">
          <div className="pointer-events-auto max-w-sm">
            <div className="mx-auto grid size-9 place-items-center rounded-lg border border-[var(--term-border)] text-muted-foreground">
              <TerminalWindow weight="regular" className="size-4" />
            </div>
            <p className="mt-2.5 text-[calc(12px*var(--font-scale))] font-medium text-foreground">
              {t("terminal.desktopOnly")}
            </p>
            <p className="mt-1 text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
              {t("terminal.desktopOnlyHint")}
            </p>
            <code className="mt-2 inline-block rounded border border-[var(--term-border)] px-1.5 py-0.5 font-mono text-[calc(10px*var(--font-scale))] text-[var(--term-dim)]">
              pnpm tauri dev
            </code>
          </div>
        </div>
      ) : null}
    </div>
  );
}
