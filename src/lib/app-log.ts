import { useEffect, useState } from "react";

export type LogLevel = "info" | "warn" | "error";

export type LogEntry = {
  id: number;
  /** Epoch milliseconds. */
  at: number;
  level: LogLevel;
  /** Short subsystem name, e.g. `agent`, `fs`, `session`. */
  source: string;
  message: string;
};

const MAX_ENTRIES = 500;

let seq = 0;
let entries: LogEntry[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Appends one line to the in-memory run log shown in the Logs tab. */
export function logEvent(
  level: LogLevel,
  source: string,
  message: string,
): void {
  seq += 1;
  entries = [...entries, { id: seq, at: Date.now(), level, source, message }];
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
  emit();
}

export function clearLog(): void {
  entries = [];
  emit();
}

export function logSnapshot(): LogEntry[] {
  return entries;
}

/** Subscribes a component to the log; returns the current entries. */
export function useAppLog(): LogEntry[] {
  const [current, setCurrent] = useState<LogEntry[]>(entries);

  useEffect(() => {
    const update = () => setCurrent(entries);
    listeners.add(update);
    // Re-sync in case a line was written between render and subscribe.
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);

  return current;
}
