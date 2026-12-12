import {
  Check,
  Circle,
  CircleNotch,
  ListChecks,
} from "@phosphor-icons/react";
import type { Task, TaskStatus } from "@/lib/chat-data";
import { useI18n, type TKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  PanelBody,
  PanelCard,
  PanelHeader,
} from "@/components/chat/PanelCard";

function statusLabel(status: TaskStatus): TKey {
  if (status === "done") return "tasks.done";
  if (status === "active") return "tasks.active";
  return "tasks.todo";
}

type TasksPanelProps = {
  tasks: Task[];
  open: boolean;
  onToggle: () => void;
};

export function TasksPanel({ tasks, open, onToggle }: TasksPanelProps) {
  const { t } = useI18n();
  const done = tasks.filter((task) => task.status === "done").length;
  const total = tasks.length;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  const live = tasks.some((task) => task.status === "active");

  return (
    <PanelCard accent={live}>
      <PanelHeader
        icon={<ListChecks className="size-3.5" />}
        title={t("tasks.title")}
        meta={t("tasks.complete", { done, total })}
        trailing={
          <span className="flex items-center gap-2">
            <span className="h-[3px] w-10 overflow-hidden rounded-full bg-foreground/10">
              <span
                className="block h-full rounded-full bg-foreground/50 transition-[width] duration-500 ease-out"
                style={{ width: `${percent}%` }}
              />
            </span>
            <span className="font-mono text-[calc(9.5px*var(--font-scale))] tabular-nums text-muted-foreground/65">
              {percent}%
            </span>
          </span>
        }
        open={open}
        onToggle={onToggle}
        label={open ? t("tasks.hide") : t("tasks.show")}
      />

      <PanelBody open={open}>
        <ul className="px-2 py-1.5">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex min-h-7 items-center gap-2.5 rounded-md px-2 py-0.5 transition-colors hover:bg-foreground/[0.03]"
            >
              <span className="grid size-3.5 shrink-0 place-items-center">
                {task.status === "done" ? (
                  <Check
                    weight="bold"
                    className="size-3 text-muted-foreground/70"
                    aria-label={t("tasks.done")}
                  />
                ) : task.status === "active" ? (
                  <CircleNotch
                    weight="bold"
                    className="size-2.5 animate-spin text-foreground"
                    aria-label={t("tasks.active")}
                  />
                ) : (
                  <Circle
                    className="size-2 text-muted-foreground/25"
                    aria-label={t("tasks.todo")}
                  />
                )}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[calc(11.5px*var(--font-scale))]",
                  task.status === "done" && "text-muted-foreground/70",
                  task.status === "active" &&
                    "working-pulse font-medium text-foreground",
                  task.status === "todo" && "text-muted-foreground/55",
                )}
              >
                {task.status === "active" && task.activeLabel
                  ? task.activeLabel
                  : task.label ?? (task.labelKey ? t(task.labelKey) : "")}
              </span>
              {task.status === "active" ? (
                <span className="flex shrink-0 items-center gap-1 font-mono text-[calc(9px*var(--font-scale))] tabular-nums text-muted-foreground/70">
                  <span className="relative flex size-1">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-foreground opacity-40" />
                    <span className="relative inline-flex size-1 rounded-full bg-foreground" />
                  </span>
                  {t(statusLabel(task.status))}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </PanelBody>
    </PanelCard>
  );
}
