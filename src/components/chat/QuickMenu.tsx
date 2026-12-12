import { useEffect, useRef } from "react";
import {
  CaretLeft,
  CaretRight,
  Check,
  Cpu,
  FolderOpen,
  GearSix,
  Plugs,
  PlugsConnected,
  Robot,
  Sparkle,
} from "@phosphor-icons/react";
import { useI18n, type TKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type QuickGroup =
  | "model"
  | "provider"
  | "agent"
  | "skill"
  | "mcp"
  | "workspace"
  | "action";

export type QuickItem = {
  id: string;
  group: QuickGroup;
  label: string;
  description?: string;
  badge?: string;
  current?: boolean;
  run: () => void;
};

export type QuickRow =
  | { kind: "folder"; group: QuickGroup; count: number }
  | { kind: "item"; item: QuickItem };

export const GROUP_ORDER: QuickGroup[] = [
  "agent",
  "model",
  "provider",
  "skill",
  "mcp",
  "workspace",
  "action",
];

function GroupIcon({ group }: { group: QuickGroup }) {
  const className = "size-3";
  switch (group) {
    case "model":
      return <Cpu className={className} />;
    case "provider":
      return <Plugs className={className} />;
    case "agent":
      return <Robot className={className} />;
    case "skill":
      return <Sparkle className={className} />;
    case "mcp":
      return <PlugsConnected className={className} />;
    case "workspace":
      return <FolderOpen className={className} />;
    default:
      return <GearSix className={className} />;
  }
}

type QuickMenuProps = {
  rows: QuickRow[];
  active: number;
  /** The group whose items are currently listed, if any. */
  folder: QuickGroup | null;
  onHover: (index: number) => void;
  onPick: (row: QuickRow) => void;
  onBack: () => void;
};

/**
 * Lightweight popover for the `/` and `@` composer shortcuts. It starts as a
 * short folder list — agent, model, skills, MCP, workspaces — and only opens one
 * folder at a time, so the menu never becomes a wall of every option.
 */
export function QuickMenu({
  rows,
  active,
  folder,
  onHover,
  onPick,
  onBack,
}: QuickMenuProps) {
  const { t } = useI18n();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-quick-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, folder]);

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={t("quick.title")}
      className="absolute inset-x-0 bottom-full z-50 mb-1.5 max-h-[320px] overflow-y-auto rounded-lg border border-border/70 bg-popover/95 p-1 shadow-lg shadow-black/10 backdrop-blur"
    >
      {folder ? (
        <button
          type="button"
          onClick={onBack}
          className="mb-0.5 flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-start text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <CaretLeft weight="bold" className="size-2.5 shrink-0 rtl:rotate-180" />
          <GroupIcon group={folder} />
          <span className="min-w-0 flex-1 truncate text-[calc(10.5px*var(--font-scale))] font-medium">
            {t(`quick.${folder}` as TKey)}
          </span>
          <span className="shrink-0 font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground/60">
            {rows.length}
          </span>
        </button>
      ) : null}

      {rows.length === 0 ? (
        <div className="px-3 py-3 text-center text-[calc(11px*var(--font-scale))] text-muted-foreground">
          {t("quick.empty")}
        </div>
      ) : null}

      {rows.map((row, index) => {
        const selected = index === active;
        if (row.kind === "folder") {
          return (
            <button
              key={`folder:${row.group}`}
              type="button"
              role="option"
              aria-selected={selected}
              data-quick-index={index}
              onPointerMove={() => onHover(index)}
              onClick={() => onPick(row)}
              className={cn(
                "flex w-full items-center gap-2 rounded px-1.5 py-1 text-start transition-colors",
                selected
                  ? "bg-muted text-foreground"
                  : "text-foreground/90 hover:bg-muted/60",
              )}
            >
              <span className="text-muted-foreground">
                <GroupIcon group={row.group} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[calc(11px*var(--font-scale))] font-medium">
                {t(`quick.${row.group}` as TKey)}
              </span>
              <span className="shrink-0 font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground/60">
                {row.count}
              </span>
              <CaretRight
                weight="bold"
                className="size-2.5 shrink-0 text-muted-foreground/50 rtl:rotate-180"
              />
            </button>
          );
        }

        const item = row.item;
        return (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={selected}
            data-quick-index={index}
            onPointerMove={() => onHover(index)}
            onClick={() => onPick(row)}
            className={cn(
              "flex w-full items-center gap-2 rounded px-1.5 py-1 text-start transition-colors",
              selected
                ? "bg-muted text-foreground"
                : "text-foreground/90 hover:bg-muted/60",
            )}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[calc(11px*var(--font-scale))] font-medium">
                {item.label}
              </span>
              {item.description ? (
                <span className="block truncate text-[calc(9.5px*var(--font-scale))] text-muted-foreground/70">
                  {item.description}
                </span>
              ) : null}
            </span>
            {item.current ? (
              <Check
                weight="bold"
                className="size-2.5 shrink-0 text-emerald-600 dark:text-emerald-400"
              />
            ) : null}
            {item.badge ? (
              <span className="shrink-0 rounded border border-border/60 px-1 font-mono text-[calc(8px*var(--font-scale))] text-muted-foreground/70">
                {item.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
