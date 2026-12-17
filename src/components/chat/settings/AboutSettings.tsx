import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowSquareOut,
  ArrowsClockwise,
  CheckCircle,
  CircleNotch,
  Info,
  Scales,
} from "@phosphor-icons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "@/lib/i18n";
import { isNativeTerminal } from "@/lib/terminal-api";
import {
  PrimaryButton,
  SettingsHero,
  SettingsSection,
} from "@/components/chat/settings/controls";

type AppInfo = { version: string; tauri: string; os: string };

const LICENSES: { name: string; license: string; url: string }[] = [
  { name: "cersei", license: "MIT", url: "https://github.com/pacifio/cersei" },
  { name: "Tauri", license: "MIT / Apache-2.0", url: "https://tauri.app" },
  { name: "React", license: "MIT", url: "https://react.dev" },
  { name: "xterm.js", license: "MIT", url: "https://xtermjs.org" },
  {
    name: "Phosphor Icons",
    license: "MIT",
    url: "https://phosphoricons.com",
  },
  {
    name: "Tailwind CSS",
    license: "MIT",
    url: "https://tailwindcss.com",
  },
];

type UpdateState = "idle" | "checking" | "unavailable";

export function AboutSettings() {
  const { t } = useI18n();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [update, setUpdate] = useState<UpdateState>("idle");

  useEffect(() => {
    if (!isNativeTerminal) return;
    let cancelled = false;
    void (async () => {
      try {
        const found = await invoke<AppInfo>("app_info");
        if (!cancelled) setInfo(found);
      } catch {
        /* keep fallback */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const version = info?.version ?? "0.1.0";

  const checkUpdates = () => {
    setUpdate("checking");
    window.setTimeout(() => setUpdate("unavailable"), 700);
  };

  const open = (url: string) => {
    void openUrl(url).catch(() => {});
  };

  return (
    <div className="space-y-4">
      <SettingsHero
        icon={<Info weight="regular" className="size-5" />}
        title={t("settings.tab.about")}
        description={t("settings.about.desc")}
      >
        <span className="rounded-full border border-border/60 bg-card/50 px-2.5 py-1 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground">
          v{version}
        </span>
      </SettingsHero>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <div className="space-y-3">
          <SettingsSection
            icon={<Info className="size-4" />}
            title={t("about.version")}
            description={t("about.versionDesc")}
          >
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-[calc(12.5px*var(--font-scale))] font-semibold tracking-tight">
                  {t("app.name")}{" "}
                  <span className="font-mono text-[calc(11px*var(--font-scale))] font-normal text-muted-foreground">
                    v{version}
                  </span>
                </p>
                <p className="mt-0.5 text-[calc(10.5px*var(--font-scale))] leading-4 text-muted-foreground">
                  {t("app.tagline")}
                  {info
                    ? ` · Tauri ${info.tauri} · ${info.os}`
                    : ` · ${t("about.webPreview")}`}
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-border px-2 py-0.5 font-mono text-[calc(10px*var(--font-scale))] text-muted-foreground">
                {t("app.alpha")}
              </span>
            </div>
          </SettingsSection>

          <SettingsSection
            icon={<ArrowsClockwise className="size-4" />}
            title={t("about.updates")}
            description={t("about.updatesDesc")}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[calc(10.5px*var(--font-scale))] leading-5 text-muted-foreground">
                {update === "unavailable"
                  ? t("about.updatesUnavailable")
                  : update === "checking"
                    ? t("about.checking")
                    : t("about.updatesHint")}
              </p>
              <PrimaryButton
                onClick={checkUpdates}
                disabled={update === "checking"}
                className="h-8 px-2.5"
              >
                {update === "checking" ? (
                  <CircleNotch className="size-3 animate-spin" />
                ) : update === "unavailable" ? (
                  <CheckCircle className="size-3" />
                ) : (
                  <ArrowsClockwise className="size-3" />
                )}
                {t("about.check")}
              </PrimaryButton>
            </div>
          </SettingsSection>
        </div>

        <SettingsSection
          icon={<Scales className="size-4" />}
          title={t("about.licenses")}
          description={t("about.licensesDesc")}
        >
          <div className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-background/60">
            {LICENSES.map((entry) => (
              <div
                key={entry.name}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <span className="truncate text-[calc(11px*var(--font-scale))] font-medium">
                  {entry.name}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-[calc(10.5px*var(--font-scale))] text-muted-foreground">
                    {entry.license}
                  </span>
                  <button
                    type="button"
                    onClick={() => open(entry.url)}
                    title={entry.url}
                    aria-label={entry.url}
                    className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                  >
                    <ArrowSquareOut className="size-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[calc(10px*var(--font-scale))] leading-4 text-muted-foreground/80">
            {t("about.licensesHint")}
          </p>
        </SettingsSection>
      </div>
    </div>
  );
}
