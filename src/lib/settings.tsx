import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type FontFamily =
  | "sans"
  | "tahoma"
  | "arial"
  | "verdana"
  | "trebuchet"
  | "georgia"
  | "palatino"
  | "times"
  | "jetbrains"
  | "cascadia"
  | "consolas"
  | "courier";

export type FontOption = {
  id: FontFamily;
  name: string;
  stack: string;
};

export const FONT_FAMILIES: FontOption[] = [
  {
    id: "sans",
    name: "Segoe UI",
    stack:
      '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Noto Sans Arabic", Tahoma, Arial, sans-serif',
  },
  {
    id: "tahoma",
    name: "Tahoma",
    stack: 'Tahoma, "Segoe UI", "Noto Sans Arabic", Arial, sans-serif',
  },
  {
    id: "arial",
    name: "Arial",
    stack: 'Arial, "Segoe UI", "Noto Sans Arabic", Helvetica, sans-serif',
  },
  {
    id: "verdana",
    name: "Verdana",
    stack: 'Verdana, "Segoe UI", "Noto Sans Arabic", Geneva, sans-serif',
  },
  {
    id: "trebuchet",
    name: "Trebuchet MS",
    stack: '"Trebuchet MS", "Segoe UI", "Noto Sans Arabic", sans-serif',
  },
  {
    id: "georgia",
    name: "Georgia",
    stack: 'Georgia, "Noto Naskh Arabic", "Times New Roman", serif',
  },
  {
    id: "palatino",
    name: "Palatino Linotype",
    stack:
      '"Palatino Linotype", Palatino, "Book Antiqua", "Noto Naskh Arabic", serif',
  },
  {
    id: "times",
    name: "Times New Roman",
    stack: '"Times New Roman", "Noto Naskh Arabic", Times, serif',
  },
  {
    id: "jetbrains",
    name: "JetBrains Mono",
    stack:
      '"JetBrains Mono Variable", "Cascadia Mono", Consolas, "Noto Sans Arabic", ui-monospace, monospace',
  },
  {
    id: "cascadia",
    name: "Cascadia Mono",
    stack:
      '"Cascadia Mono", "Cascadia Code", Consolas, "Noto Sans Arabic", ui-monospace, monospace',
  },
  {
    id: "consolas",
    name: "Consolas",
    stack: 'Consolas, "Cascadia Mono", "Courier New", ui-monospace, monospace',
  },
  {
    id: "courier",
    name: "Courier New",
    stack: '"Courier New", Courier, ui-monospace, monospace',
  },
];

export const FONT_STACKS = Object.fromEntries(
  FONT_FAMILIES.map((font) => [font.id, font.stack]),
) as Record<FontFamily, string>;

export const FONT_SIZE_MIN = 0.85;
export const FONT_SIZE_MAX = 1.4;
export const FONT_SIZE_STEP = 0.05;
export const FONT_SIZE_DEFAULT = 1;

const FAMILY_KEY = "cersei-font-family";
const SIZE_KEY = "cersei-font-size";

function clampSize(value: number) {
  return Math.min(
    FONT_SIZE_MAX,
    Math.max(FONT_SIZE_MIN, Math.round(value * 100) / 100),
  );
}

function initialFamily(): FontFamily {
  if (typeof window === "undefined") return "sans";
  const stored = window.localStorage.getItem(FAMILY_KEY);
  return FONT_FAMILIES.some((font) => font.id === stored)
    ? (stored as FontFamily)
    : "sans";
}

function initialSize(): number {
  if (typeof window === "undefined") return FONT_SIZE_DEFAULT;
  const stored = Number(window.localStorage.getItem(SIZE_KEY));
  return Number.isFinite(stored) && stored > 0
    ? clampSize(stored)
    : FONT_SIZE_DEFAULT;
}

type SettingsValue = {
  fontFamily: FontFamily;
  setFontFamily: (family: FontFamily) => void;
  fontScale: number;
  setFontScale: (scale: number) => void;
  resetFont: () => void;
};

const SettingsContext = createContext<SettingsValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [fontFamily, setFontFamilyState] = useState<FontFamily>(initialFamily);
  const [fontScale, setFontScaleState] = useState<number>(initialSize);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--app-font",
      FONT_STACKS[fontFamily],
    );
    window.localStorage.setItem(FAMILY_KEY, fontFamily);
  }, [fontFamily]);

  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--font-scale",
      // Fold the density preference in: compact (0.9) scales every
      // calc(px * var(--font-scale)) text size, not just rem spacing.
      `calc(${fontScale} * var(--density-scale, 1))`,
    );
    window.localStorage.setItem(SIZE_KEY, String(fontScale));
  }, [fontScale]);

  const setFontFamily = useCallback(
    (next: FontFamily) => setFontFamilyState(next),
    [],
  );
  const setFontScale = useCallback(
    (next: number) => setFontScaleState(clampSize(next)),
    [],
  );
  const resetFont = useCallback(() => {
    setFontFamilyState("sans");
    setFontScaleState(FONT_SIZE_DEFAULT);
  }, []);

  const value = useMemo<SettingsValue>(
    () => ({
      fontFamily,
      setFontFamily,
      fontScale,
      setFontScale,
      resetFont,
    }),
    [fontFamily, fontScale, setFontFamily, setFontScale, resetFont],
  );

  return (
    <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
  );
}

export function useFontSettings() {
  const context = useContext(SettingsContext);
  if (!context)
    throw new Error("useFontSettings must be used inside SettingsProvider");
  return context;
}
