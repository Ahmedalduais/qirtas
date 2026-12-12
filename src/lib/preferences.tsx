import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { FontFamily } from "@/lib/settings";

export type Density = "comfortable" | "compact";
export type Motion = "full" | "reduced";
export type AgentLanguage = "auto" | "ar" | "en";

export type ShortcutAction =
  | "newChat"
  | "newTerminal"
  | "closeTab"
  | "toggleSidebar"
  | "toggleTheme"
  | "settings"
  | "commandPalette"
  | "powerSaver";

export type Shortcuts = Record<ShortcutAction, string>;

export type TerminalPrefs = {
  /** Empty string means the platform default shell. */
  shell: string;
  fontFamily: FontFamily;
  fontSize: number;
  copyOnSelect: boolean;
  rightClickPaste: boolean;
};

export type Preferences = {
  density: Density;
  motion: Motion;
  agentLanguage: AgentLanguage;
  /** Agent picked last in a composer; reused when a new chat opens. */
  lastAgentId: string;
  /** Hides the app chrome so only the conversation and composer remain. */
  powerSaver: boolean;
  shortcuts: Shortcuts;
  terminal: TerminalPrefs;
};

export const DEFAULT_SHORTCUTS: Shortcuts = {
  newChat: "Ctrl+N",
  newTerminal: "Ctrl+Shift+N",
  closeTab: "Ctrl+W",
  toggleSidebar: "Ctrl+B",
  toggleTheme: "Ctrl+Shift+L",
  settings: "Ctrl+,",
  commandPalette: "Ctrl+K",
  powerSaver: "Ctrl+Shift+P",
};

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  "newChat",
  "newTerminal",
  "closeTab",
  "toggleSidebar",
  "toggleTheme",
  "settings",
  "commandPalette",
  "powerSaver",
];

export const DEFAULT_PREFERENCES: Preferences = {
  density: "comfortable",
  motion: "full",
  agentLanguage: "auto",
  lastAgentId: "general",
  powerSaver: false,
  shortcuts: DEFAULT_SHORTCUTS,
  terminal: {
    shell: "",
    fontFamily: "jetbrains",
    fontSize: 12,
    copyOnSelect: true,
    rightClickPaste: false,
  },
};

const STORAGE_KEY = "cersei-preferences";

function loadPreferences(): Preferences {
  if (typeof window === "undefined") return DEFAULT_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<Preferences> | null;
    if (!parsed || typeof parsed !== "object") return DEFAULT_PREFERENCES;

    return {
      density: parsed.density === "compact" ? "compact" : "comfortable",
      motion: parsed.motion === "reduced" ? "reduced" : "full",
      agentLanguage:
        parsed.agentLanguage === "ar" || parsed.agentLanguage === "en"
          ? parsed.agentLanguage
          : "auto",
      lastAgentId:
        typeof parsed.lastAgentId === "string" && parsed.lastAgentId
          ? parsed.lastAgentId
          : "general",
      powerSaver: parsed.powerSaver === true,
      shortcuts: { ...DEFAULT_SHORTCUTS, ...(parsed.shortcuts ?? {}) },
      terminal: {
        ...DEFAULT_PREFERENCES.terminal,
        ...(parsed.terminal ?? {}),
      },
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function savePreferences(preferences: Preferences) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    /* ignore */
  }
}

type PreferencesValue = {
  preferences: Preferences;
  density: Density;
  motion: Motion;
  agentLanguage: AgentLanguage;
  lastAgentId: string;
  powerSaver: boolean;
  shortcuts: Shortcuts;
  terminal: TerminalPrefs;
  setDensity: (value: Density) => void;
  setMotion: (value: Motion) => void;
  setAgentLanguage: (value: AgentLanguage) => void;
  setLastAgentId: (value: string) => void;
  setPowerSaver: (value: boolean) => void;
  togglePowerSaver: () => void;
  setShortcut: (action: ShortcutAction, value: string) => void;
  resetShortcuts: () => void;
  updateTerminal: (patch: Partial<TerminalPrefs>) => void;
  resetPreferences: () => void;
};

const PreferencesContext = createContext<PreferencesValue | null>(null);

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<Preferences>(loadPreferences);

  useEffect(() => {
    savePreferences(preferences);
    const root = document.documentElement;
    root.dataset.density = preferences.density;
    root.dataset.motion = preferences.motion;
  }, [preferences]);

  const patch = useCallback((update: Partial<Preferences>) => {
    setPreferences((current) => ({ ...current, ...update }));
  }, []);

  const setDensity = useCallback(
    (density: Density) => patch({ density }),
    [patch],
  );
  const setMotion = useCallback(
    (motion: Motion) => patch({ motion }),
    [patch],
  );
  const setAgentLanguage = useCallback(
    (agentLanguage: AgentLanguage) => patch({ agentLanguage }),
    [patch],
  );
  const setLastAgentId = useCallback(
    (lastAgentId: string) => patch({ lastAgentId }),
    [patch],
  );
  const setPowerSaver = useCallback(
    (powerSaver: boolean) => patch({ powerSaver }),
    [patch],
  );
  const togglePowerSaver = useCallback(() => {
    setPreferences((current) => ({ ...current, powerSaver: !current.powerSaver }));
  }, []);
  const setShortcut = useCallback((action: ShortcutAction, value: string) => {
    setPreferences((current) => ({
      ...current,
      shortcuts: { ...current.shortcuts, [action]: value },
    }));
  }, []);
  const resetShortcuts = useCallback(() => {
    setPreferences((current) => ({
      ...current,
      shortcuts: DEFAULT_SHORTCUTS,
    }));
  }, []);
  const updateTerminal = useCallback((update: Partial<TerminalPrefs>) => {
    setPreferences((current) => ({
      ...current,
      terminal: { ...current.terminal, ...update },
    }));
  }, []);
  const resetPreferences = useCallback(
    () => setPreferences(DEFAULT_PREFERENCES),
    [],
  );

  const value = useMemo<PreferencesValue>(
    () => ({
      preferences,
      density: preferences.density,
      motion: preferences.motion,
      agentLanguage: preferences.agentLanguage,
      lastAgentId: preferences.lastAgentId,
      powerSaver: preferences.powerSaver,
      shortcuts: preferences.shortcuts,
      terminal: preferences.terminal,
      setDensity,
      setMotion,
      setAgentLanguage,
      setLastAgentId,
      setPowerSaver,
      togglePowerSaver,
      setShortcut,
      resetShortcuts,
      updateTerminal,
      resetPreferences,
    }),
    [
      preferences,
      setDensity,
      setMotion,
      setAgentLanguage,
      setLastAgentId,
      setPowerSaver,
      togglePowerSaver,
      setShortcut,
      resetShortcuts,
      updateTerminal,
      resetPreferences,
    ],
  );

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences() {
  const context = useContext(PreferencesContext);
  if (!context)
    throw new Error("usePreferences must be used inside PreferencesProvider");
  return context;
}

/** Formats a keyboard event as a stable shortcut string. */
export function shortcutFromEvent(event: KeyboardEvent | ReactKeyboardEvent) {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.metaKey) parts.push("Meta");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");

  let key = event.key;
  if (key === " ") key = "Space";
  else if (key === "Escape") return "";
  else if (key === "Control" || key === "Meta" || key === "Alt" || key === "Shift")
    return "";
  else if (key.length === 1) key = key.toUpperCase();

  if (parts.length === 0) return "";
  parts.push(key);
  return parts.join("+");
}

/** Returns true when the event matches a stored shortcut string. */
export function matchesShortcut(
  event: KeyboardEvent,
  shortcut: string,
): boolean {
  if (!shortcut) return false;
  const parts = shortcut.split("+");
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);

  const ctrl = mods.includes("Ctrl");
  const meta = mods.includes("Meta");
  const alt = mods.includes("Alt");
  const shift = mods.includes("Shift");

  if (event.ctrlKey !== ctrl) return false;
  if (event.metaKey !== meta) return false;
  if (event.altKey !== alt) return false;
  if (event.shiftKey !== shift) return false;

  const eventKey = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const expected = key === "Space" ? " " : key;
  return eventKey === expected || event.key === expected;
}
