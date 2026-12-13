import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CaretDown,
  Check,
  GearSix,
  Keyboard,
  Moon,
  Palette,
  Sparkle,
  Sun,
  TextAa,
  Translate,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import {
  FONT_FAMILIES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
  useFontSettings,
} from "@/lib/settings";
import {
  SHORTCUT_ACTIONS,
  shortcutFromEvent,
  usePreferences,
  type AgentLanguage,
  type Density,
  type Motion,
  type ShortcutAction,
} from "@/lib/preferences";
import {
  Field,
  SettingsHero,
  SettingsOption,
  SettingsSection,
  inputClass,
} from "@/components/chat/settings/controls";
import { cn } from "@/lib/utils";

function ShortcutField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [recording, setRecording] = useState(false);

  return (
    <button
      type="button"
      onClick={() => setRecording(true)}
      onBlur={() => setRecording(false)}
      onKeyDown={(event) => {
        if (!recording) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") {
          setRecording(false);
          return;
        }
        const combo = shortcutFromEvent(event);
        if (combo) {
          onChange(combo);
          setRecording(false);
        }
      }}
      className={cn(
        "flex h-8 w-full items-center justify-between gap-2 rounded-md border px-2.5 text-start font-mono text-[calc(10.5px*var(--font-scale))] transition-colors",
        recording
          ? "border-ring bg-muted/60 text-foreground ring-1 ring-ring/30"
          : "border-border bg-card text-foreground hover:bg-muted/50",
      )}
    >
      <span className="truncate">
        {recording ? t("settings.shortcutRecording") : value || t("settings.shortcutUnset")}
      </span>
      <span className="shrink-0 text-[calc(9.5px*var(--font-scale))] text-muted-foreground">
        {recording ? "…" : label}
      </span>
    </button>
  );
}

function Row({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-card px-3 py-2">
      <div className="min-w-0">
        <p className="text-[calc(11.5px*var(--font-scale))] font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function GeneralSettings() {
  const { t, lang, setLang } = useI18n();
  const { theme, setTheme } = useTheme();
  const { fontFamily, setFontFamily, fontScale, setFontScale, resetFont } =
    useFontSettings();
  const {
    density,
    setDensity,
    motion,
    setMotion,
    agentLanguage,
    setAgentLanguage,
    powerSaver,
    setPowerSaver,
    shortcuts,
    setShortcut,
    resetShortcuts,
  } = usePreferences();

  const fontRootRef = useRef<HTMLDivElement>(null);
  const [fontOpen, setFontOpen] = useState(false);

  useEffect(() => {
    if (!fontOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!fontRootRef.current?.contains(event.target as Node)) {
        setFontOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [fontOpen]);
  const percentage = Math.round(fontScale * 100);
  const activeFont =
    FONT_FAMILIES.find((font) => font.id === fontFamily) ?? FONT_FAMILIES[0];

  return (
    <div className="space-y-4">
      <SettingsHero
        icon={<GearSix weight="regular" className="size-5" />}
        title={t("settings.tab.general")}
        description={t("settings.general.desc")}
      >
        <span className="hidden text-[calc(10.5px*var(--font-scale))] text-muted-foreground sm:inline">
          {t("settings.autoSave")}
        </span>
      </SettingsHero>

      <div className="columns-1 gap-3 xl:columns-2">
        <SettingsSection
          className="mb-3 break-inside-avoid"
          icon={<Translate className="size-4" />}
          title={t("settings.language")}
          description={t("settings.languageDesc")}
        >
          <div className="grid grid-cols-2 gap-1.5">
            <SettingsOption active={lang === "en"} onClick={() => setLang("en")}>
              {lang === "en" ? <Check className="size-3.5" /> : null}
              {t("settings.english")}
            </SettingsOption>
            <SettingsOption active={lang === "ar"} onClick={() => setLang("ar")}>
              {lang === "ar" ? <Check className="size-3.5" /> : null}
              {t("settings.arabic")}
            </SettingsOption>
          </div>
        </SettingsSection>

        <SettingsSection
          className="mb-3 break-inside-avoid"
          icon={theme === "dark" ? <Moon className="size-4" /> : <Sun className="size-4" />}
          title={t("settings.appearance")}
          description={t("settings.appearanceDesc")}
        >
          <div className="grid grid-cols-2 gap-1.5">
            {(["dark", "light"] as Theme[]).map((value) => (
              <SettingsOption
                key={value}
                active={theme === value}
                onClick={() => setTheme(value)}
              >
                {value === "dark" ? (
                  <Moon className="size-3.5" />
                ) : (
                  <Sun className="size-3.5" />
                )}
                {t(value === "dark" ? "settings.dark" : "settings.light")}
              </SettingsOption>
            ))}
          </div>
        </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<TextAa className="size-4" />}
        title={t("settings.font")}
        description={t("settings.fontDesc")}
        aside={
          <button
            type="button"
            onClick={resetFont}
            className="h-6 rounded-md border border-border bg-card px-2 text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("settings.fontReset")}
          </button>
        }
      >
        <div ref={fontRootRef} className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={fontOpen}
            aria-label={t("settings.font")}
            onClick={() => setFontOpen((current) => !current)}
            className={cn(
              "flex h-9 w-full items-center justify-between gap-2 rounded-md border border-border bg-card px-3 text-start transition-colors",
              "hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              fontOpen && "bg-muted/60",
            )}
          >
            <span
              className="truncate text-[calc(12px*var(--font-scale))] font-medium text-foreground"
              style={{ fontFamily: activeFont.stack }}
            >
              {activeFont.name}
            </span>
            <CaretDown
              weight="bold"
              className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform duration-150",
                fontOpen && "rotate-180",
              )}
            />
          </button>

          {fontOpen && (
            <div
              role="listbox"
              aria-label={t("settings.font")}
              className="animate-menu-in absolute inset-x-0 top-full z-30 mt-1 max-h-44 overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-2xl shadow-black/20 dark:shadow-black/50"
            >
              {FONT_FAMILIES.map((option) => {
                const selected = option.id === fontFamily;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      setFontFamily(option.id);
                      setFontOpen(false);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start transition-colors",
                      "hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
                      selected && "bg-muted/70",
                    )}
                  >
                    <span
                      className="min-w-0 flex-1 truncate text-[calc(12px*var(--font-scale))] font-medium text-foreground"
                      style={{ fontFamily: option.stack }}
                    >
                      {option.name}
                    </span>
                    <Check
                      weight="bold"
                      className={cn(
                        "size-3 shrink-0 text-foreground transition-opacity",
                        selected ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-3 rounded-md border border-border/70 bg-card px-3 py-2">
          <span className="text-[calc(10px*var(--font-scale))] font-medium uppercase tracking-wider text-muted-foreground">
            {t("settings.preview")}
          </span>
          <span
            className="min-w-0 truncate text-[calc(13px*var(--font-scale))] text-foreground"
            style={{ fontFamily: activeFont.stack }}
          >
            {t("settings.font.sample")}
          </span>
        </div>

        <div className="mt-2.5 flex items-center gap-3">
          <span className="text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground">A</span>
          <input
            type="range"
            min={Math.round(FONT_SIZE_MIN * 100)}
            max={Math.round(FONT_SIZE_MAX * 100)}
            step={Math.round(FONT_SIZE_STEP * 100)}
            value={percentage}
            onChange={(event) => setFontScale(Number(event.target.value) / 100)}
            aria-label={t("settings.fontSize")}
            className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-border"
            style={{ accentColor: "var(--foreground)" }}
          />
          <span className="text-[calc(15px*var(--font-scale))] font-medium text-muted-foreground">A</span>
          <span className="w-12 shrink-0 text-end font-mono text-[calc(11px*var(--font-scale))] tabular-nums text-foreground">
            {t("settings.fontSizeValue", { value: percentage })}
          </span>
        </div>
      </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<Palette className="size-4" />}
        title={t("settings.interface")}
        description={t("settings.interfaceDesc")}
      >
        <div className="space-y-2">
          <Row
            title={t("settings.density")}
            description={t("settings.densityDesc")}
          >
            <div className="flex gap-1">
              {(
                [
                  ["comfortable", "settings.densityComfortable"],
                  ["compact", "settings.densityCompact"],
                ] as [Density, "settings.densityComfortable" | "settings.densityCompact"][]
              ).map(([value, key]) => (
                <SettingsOption
                  key={value}
                  active={density === value}
                  onClick={() => setDensity(value)}
                  className="h-7 px-2 text-[calc(10.5px*var(--font-scale))]"
                >
                  {t(key)}
                </SettingsOption>
              ))}
            </div>
          </Row>

          <Row title={t("settings.motion")} description={t("settings.motionDesc")}>
            <div className="flex gap-1">
              {(
                [
                  ["full", "settings.motionFull"],
                  ["reduced", "settings.motionReduced"],
                ] as [Motion, "settings.motionFull" | "settings.motionReduced"][]
              ).map(([value, key]) => (
                <SettingsOption
                  key={value}
                  active={motion === value}
                  onClick={() => setMotion(value)}
                  className="h-7 px-2 text-[calc(10.5px*var(--font-scale))]"
                >
                  {t(key)}
                </SettingsOption>
              ))}
            </div>
          </Row>

          <Row
            title={t("settings.agentLanguage")}
            description={t("settings.agentLanguageDesc")}
          >
            <select
              value={agentLanguage}
              onChange={(event) =>
                setAgentLanguage(event.target.value as AgentLanguage)
              }
              aria-label={t("settings.agentLanguage")}
              className={cn(inputClass, "h-7 w-32 text-[calc(10.5px*var(--font-scale))]")}
            >
              <option value="auto">{t("settings.agentLanguageAuto")}</option>
              <option value="ar">{t("settings.arabic")}</option>
              <option value="en">{t("settings.english")}</option>
            </select>
          </Row>

          <Row
            title={t("power.enter")}
            description={t("power.hint", { shortcut: shortcuts.powerSaver })}
          >
            <SettingsOption
              active={powerSaver}
              onClick={() => setPowerSaver(!powerSaver)}
              className="h-7 px-2 text-[calc(10.5px*var(--font-scale))]"
            >
              {powerSaver ? t("power.exit") : t("power.enter")}
            </SettingsOption>
          </Row>
        </div>
      </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<Keyboard className="size-4" />}
        title={t("settings.shortcuts")}
        description={t("settings.shortcutsDesc")}
        aside={
          <button
            type="button"
            onClick={resetShortcuts}
            className="h-6 rounded-md border border-border bg-card px-2 text-[calc(10px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t("settings.shortcutsReset")}
          </button>
        }
      >
        <p className="mb-2 flex items-center gap-1.5 text-[calc(10px*var(--font-scale))] text-muted-foreground/80">
          <Sparkle className="size-3" />
          {t("settings.shortcutsHint")}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {SHORTCUT_ACTIONS.map((action) => (
            <Field key={action} label={t(`settings.shortcut.${action}`)}>
              <ShortcutField
                label={t(`settings.shortcut.${action}`)}
                value={shortcuts[action]}
                onChange={(value) =>
                  setShortcut(action as ShortcutAction, value)
                }
              />
            </Field>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<GearSix className="size-4" />}
        title={t("settings.advanced")}
        description={t("settings.advancedDesc")}
      >
        <p className="text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
          {t("settings.advancedHint")}
        </p>
      </SettingsSection>
      </div>
    </div>
  );
}
