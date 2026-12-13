import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  CopySimple,
  CursorText,
  Keyboard,
  TerminalWindow,
  TextAa,
} from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { usePreferences } from "@/lib/preferences";
import {
  FONT_FAMILIES,
  type FontFamily,
} from "@/lib/settings";
import {
  Field,
  SettingsHero,
  SettingsSection,
  ToggleRow,
  inputClass,
} from "@/components/chat/settings/controls";
import { cn } from "@/lib/utils";
import { isNativeTerminal } from "@/lib/terminal-api";

type ShellInfo = { id: string; label: string; path: string };

const FALLBACK_SHELLS: ShellInfo[] =
  typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent)
    ? [
        { id: "powershell", label: "Windows PowerShell", path: "powershell.exe" },
        { id: "cmd", label: "Command Prompt", path: "cmd.exe" },
      ]
    : [
        { id: "default", label: "Default shell", path: "sh" },
        { id: "bash", label: "Bash", path: "bash" },
      ];

export function TerminalSettings() {
  const { t } = useI18n();
  const { terminal, updateTerminal } = usePreferences();
  const [shells, setShells] = useState<ShellInfo[]>(FALLBACK_SHELLS);

  useEffect(() => {
    if (!isNativeTerminal) return;
    let cancelled = false;
    void (async () => {
      try {
        const found = await invoke<ShellInfo[]>("shell_list");
        if (!cancelled && found.length > 0) setShells(found);
      } catch {
        /* keep fallback list */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const monoFonts = FONT_FAMILIES.filter((font) =>
    ["jetbrains", "cascadia", "consolas", "courier", "tahoma", "arial"].includes(
      font.id,
    ),
  );

  return (
    <div className="space-y-4">
      <SettingsHero
        icon={<TerminalWindow weight="regular" className="size-5" />}
        title={t("settings.tab.terminal")}
        description={t("settings.terminal.desc")}
      >
        <span className="hidden text-[calc(10.5px*var(--font-scale))] text-muted-foreground sm:inline">
          {t("settings.autoSave")}
        </span>
      </SettingsHero>

      <div className="columns-1 gap-3 xl:columns-2">
        <SettingsSection
          className="mb-3 break-inside-avoid"
          icon={<TerminalWindow className="size-4" />}
          title={t("terminalSettings.shell")}
          description={t("terminalSettings.shellDesc")}
        >
        <Field label={t("terminalSettings.defaultShell")}>
          <select
            value={terminal.shell}
            onChange={(event) => updateTerminal({ shell: event.target.value })}
            aria-label={t("terminalSettings.defaultShell")}
            className={cn(inputClass, "font-mono text-[calc(10.5px*var(--font-scale))]")}
          >
            <option value="">{t("terminalSettings.systemDefault")}</option>
            {shells.map((shell) => (
              <option key={shell.id} value={shell.id}>
                {shell.label} — {shell.path}
              </option>
            ))}
          </select>
        </Field>
        <p className="mt-1.5 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
          {t("terminalSettings.shellHint")}
        </p>
      </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<TextAa className="size-4" />}
        title={t("terminalSettings.font")}
        description={t("terminalSettings.fontDesc")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("terminalSettings.fontFamily")}>
            <select
              value={terminal.fontFamily}
              onChange={(event) =>
                updateTerminal({ fontFamily: event.target.value as FontFamily })
              }
              aria-label={t("terminalSettings.fontFamily")}
              className={cn(inputClass, "text-[calc(11px*var(--font-scale))]")}
            >
              {monoFonts.map((font) => (
                <option key={font.id} value={font.id}>
                  {font.name}
                </option>
              ))}
            </select>
          </Field>

          <Field label={t("terminalSettings.fontSize")}>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={9}
                max={20}
                step={1}
                value={terminal.fontSize}
                onChange={(event) =>
                  updateTerminal({ fontSize: Number(event.target.value) })
                }
                aria-label={t("terminalSettings.fontSize")}
                className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-border"
                style={{ accentColor: "var(--foreground)" }}
              />
              <span className="w-10 shrink-0 text-end font-mono text-[calc(11px*var(--font-scale))] tabular-nums">
                {terminal.fontSize}px
              </span>
            </div>
          </Field>
        </div>
      </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<CopySimple className="size-4" />}
        title={t("terminalSettings.clipboard")}
        description={t("terminalSettings.clipboardDesc")}
      >
        <div className="space-y-2">
          <ToggleRow
            checked={terminal.copyOnSelect}
            onChange={(copyOnSelect) => updateTerminal({ copyOnSelect })}
            label={t("terminalSettings.copyOnSelect")}
            description={t("terminalSettings.copyOnSelectDesc")}
          />
          <ToggleRow
            checked={terminal.rightClickPaste}
            onChange={(rightClickPaste) => updateTerminal({ rightClickPaste })}
            label={t("terminalSettings.rightClickPaste")}
            description={t("terminalSettings.rightClickPasteDesc")}
          />
        </div>

        <div className="mt-2 flex items-start gap-2 rounded-md border border-border/70 bg-card px-3 py-2">
          <Keyboard className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 text-[calc(10px*var(--font-scale))] leading-5 text-muted-foreground">
            <p className="font-mono text-[calc(10px*var(--font-scale))] text-foreground">
              Ctrl+Shift+C · Ctrl+Shift+V
            </p>
            <p>{t("terminalSettings.clipboardHint")}</p>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        className="mb-3 break-inside-avoid"
        icon={<CursorText className="size-4" />}
        title={t("terminalSettings.cursor")}
        description={t("terminalSettings.cursorDesc")}
      >
        <p className="rounded-md border border-border/70 bg-card px-3 py-2 text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
          {t("terminalSettings.cursorHint")}
        </p>
      </SettingsSection>
      </div>
    </div>
  );
}
