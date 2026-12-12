import {
  Fragment,
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import {
  CaretDown,
  ChatCircleDots,
  ColumnsPlusRight,
  DotsSixVertical,
  MagnifyingGlass,
  RowsPlusBottom,
  TerminalWindow,
  X,
} from "@phosphor-icons/react";
import { ChatView } from "@/components/chat/ChatView";
import { ContextMenu, type ContextMenuItem } from "@/components/ui/context-menu";
import { useI18n } from "@/lib/i18n";
import { agentClose } from "@/lib/agent";
import { resolveAgentSessionId } from "@/lib/agent-chat";
import {
  isNativeTerminal,
  type TerminalStatus,
} from "@/lib/terminal-api";
import { disposeTerminal } from "@/lib/terminal-dispose";
import {
  MAX_PANES,
  countPanes,
  createPane,
  findPane,
  insertionForEdge,
  movePane,
  removePane,
  resizeSplit,
  splitPane,
  updatePane,
  type DropEdge,
  type PaneKind,
  type PaneLeaf,
  type PaneNode,
} from "@/lib/panes";
import { cn } from "@/lib/utils";

// xterm and its addons are only needed once a terminal pane exists.
const TerminalView = lazy(() =>
  import("@/components/chat/TerminalView").then((module) => ({
    default: module.TerminalView,
  })),
);

type PaneLayoutProps = {
  layout: PaneNode;
  workspacePath: string;
  onChange: (layout: PaneNode) => void;
  /** Power-saver: no pane headers, borders, or padding. */
  minimal?: boolean;
  workspaces?: { id: string; name: string }[];
  activeWorkspaceId?: string;
  onWorkspaceChange?: (id: string) => void;
  onNewWorkspace?: () => void;
};

type HoverState = { id: string; edge: DropEdge } | null;

type TreeProps = {
  node: PaneNode;
  workspacePath: string;
  count: number;
  dragId: string | null;
  hover: HoverState;
  terminalStatuses: Record<string, TerminalStatus>;
  onTerminalStatus: (id: string, status: TerminalStatus) => void;
  onPointerDragStart: (id: string, x: number, y: number) => void;
  onAdd: (
    targetId: string,
    orientation: "row" | "column",
    kind: PaneKind,
  ) => void;
  onClose: (id: string) => void;
  onResize: (splitId: string, sizes: number[] | null) => void;
  onAgentChange: (id: string, agentId: string) => void;
  minimal?: boolean;
  workspaces?: { id: string; name: string }[];
  activeWorkspaceId?: string;
  onWorkspaceChange?: (id: string) => void;
  onNewWorkspace?: () => void;
};

const EDGES: DropEdge[] = ["left", "right", "top", "bottom"];

const EDGE_PLACEMENT: Record<DropEdge, string> = {
  left: "inset-y-1 left-1 w-[46%]",
  right: "inset-y-1 right-1 w-[46%]",
  top: "inset-x-1 top-1 h-[46%]",
  bottom: "inset-x-1 bottom-1 h-[46%]",
};

function edgeAt(x: number, y: number, rect: DOMRect): DropEdge {
  const fx = Math.min(1, Math.max(0, (x - rect.left) / rect.width));
  const fy = Math.min(1, Math.max(0, (y - rect.top) / rect.height));
  const distance: Record<DropEdge, number> = {
    left: fx,
    right: 1 - fx,
    top: fy,
    bottom: 1 - fy,
  };
  return EDGES.reduce(
    (best, edge) => (distance[edge] < distance[best] ? edge : best),
    "left" as DropEdge,
  );
}

function SplitMenu({
  orientation,
  onAdd,
}: {
  orientation: "row" | "column";
  onAdd: (kind: PaneKind) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const Icon = orientation === "row" ? ColumnsPlusRight : RowsPlusBottom;
  const label =
    orientation === "row"
      ? t("pane.splitVertical")
      : t("pane.splitHorizontal");

  const items: { kind: PaneKind; icon: ReactNode; label: string }[] = [
    {
      kind: "chat",
      icon: <ChatCircleDots className="size-3.5" />,
      label: t("pane.addChat"),
    },
    {
      kind: "terminal",
      icon: <TerminalWindow className="size-3.5" />,
      label: t("pane.addTerminal"),
    },
  ];

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        aria-label={label}
        className={cn(
          "flex h-5 items-center gap-0.5 rounded px-1 text-muted-foreground transition-colors",
          "hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          open && "bg-muted text-foreground",
        )}
      >
        <Icon weight="regular" className="size-3.5" />
        <CaretDown weight="bold" className="size-2" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={label}
          className="absolute end-0 top-full z-50 mt-1 w-40 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xl shadow-black/20 dark:shadow-black/50"
        >
          {items.map((item) => (
            <button
              key={item.kind}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onAdd(item.kind);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-[calc(11px*var(--font-scale))] font-medium transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
            >
              <span className="text-muted-foreground">{item.icon}</span>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SplitDivider({
  orientation,
  index,
  sizes,
  containerRef,
  onResize,
}: {
  orientation: "row" | "column";
  index: number;
  sizes: number[];
  containerRef: RefObject<HTMLDivElement | null>;
  onResize: (sizes: number[] | null) => void;
}) {
  const { t, isRTL } = useI18n();
  const dragRef = useRef<{
    start: number;
    sizes: number[];
    total: number;
  } | null>(null);
  const resizing = useRef(false);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.total <= 0) return;

      const current = orientation === "row" ? event.clientX : event.clientY;
      let delta = (current - drag.start) / drag.total;
      if (orientation === "row" && isRTL) delta = -delta;

      const pair = drag.sizes[index] + drag.sizes[index + 1];
      const min = Math.min(0.16, pair / 2);
      const next = [...drag.sizes];
      next[index] = Math.min(pair - min, Math.max(min, drag.sizes[index] + delta));
      next[index + 1] = pair - next[index];
      onResize(next);
    };

    const stop = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      if (resizing.current) {
        resizing.current = false;
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [orientation, index, isRTL, onResize]);

  return (
    <div
      role="separator"
      aria-orientation={orientation === "row" ? "vertical" : "horizontal"}
      title={t("pane.resize")}
      onDoubleClick={() => onResize(null)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        event.preventDefault();
        dragRef.current = {
          start: orientation === "row" ? event.clientX : event.clientY,
          sizes: [...sizes],
          total: orientation === "row" ? rect.width : rect.height,
        };
        resizing.current = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor =
          orientation === "row" ? "col-resize" : "row-resize";
      }}
      className={cn(
        "group relative z-10 shrink-0 touch-none",
        orientation === "row"
          ? "w-2 cursor-col-resize"
          : "h-2 cursor-row-resize",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute rounded-full bg-border transition-colors group-hover:bg-foreground/40 group-active:bg-foreground/50",
          orientation === "row"
            ? "inset-y-1.5 left-1/2 w-px -translate-x-1/2"
            : "inset-x-1.5 top-1/2 h-px -translate-y-1/2",
        )}
      />
    </div>
  );
}

function PaneCell({
  pane,
  count,
  dragId,
  hover,
  workspacePath,
  terminalStatuses,
  onTerminalStatus,
  onPointerDragStart,
  onAdd,
  onClose,
  onAgentChange,
  minimal = false,
  workspaces,
  activeWorkspaceId,
  onWorkspaceChange,
  onNewWorkspace,
}: TreeProps & { pane: PaneLeaf }) {
  const { t } = useI18n();
  const [clearTick, setClearTick] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const label =
    pane.title ??
    (pane.kind === "terminal"
      ? pane.titleKey
        ? t(pane.titleKey)
        : "shell"
      : pane.titleKey
        ? t(pane.titleKey)
        : t("session.new"));

  const dragging = dragId === pane.id;
  const activeDrop = hover?.id === pane.id;
  // In power saver the header doubles as the window drag handle, so pane
  // reordering (which needs the same pointer) is off.
  const canDrag = count > 1 && !minimal;
  const status =
    terminalStatuses[pane.id] ??
    (isNativeTerminal ? "connecting" : "unsupported");

  const statusTone =
    status === "ready"
      ? "bg-emerald-500"
      : status === "connecting"
        ? "bg-amber-500"
        : status === "exited" || status === "error"
          ? "bg-rose-500"
          : "bg-muted-foreground/40";

  const statusLabel = t(
    status === "ready"
      ? "terminal.status.ready"
      : status === "connecting"
        ? "terminal.status.connecting"
        : status === "exited"
          ? "terminal.status.exited"
          : status === "error"
            ? "terminal.status.error"
            : "terminal.status.unsupported",
  );

  const menuItems: ContextMenuItem[] = [
    {
      id: "chat-row",
      label: `${t("pane.addChat")} · ${t("pane.splitVertical")}`,
      icon: <ChatCircleDots className="size-3" />,
      disabled: count >= MAX_PANES,
      onSelect: () => onAdd(pane.id, "row", "chat"),
    },
    {
      id: "chat-column",
      label: `${t("pane.addChat")} · ${t("pane.splitHorizontal")}`,
      icon: <ChatCircleDots className="size-3" />,
      disabled: count >= MAX_PANES,
      onSelect: () => onAdd(pane.id, "column", "chat"),
    },
    {
      id: "terminal-row",
      label: `${t("pane.addTerminal")} · ${t("pane.splitVertical")}`,
      icon: <TerminalWindow className="size-3" />,
      disabled: count >= MAX_PANES,
      onSelect: () => onAdd(pane.id, "row", "terminal"),
    },
    {
      id: "terminal-column",
      label: `${t("pane.addTerminal")} · ${t("pane.splitHorizontal")}`,
      icon: <TerminalWindow className="size-3" />,
      disabled: count >= MAX_PANES,
      onSelect: () => onAdd(pane.id, "column", "terminal"),
    },
    {
      id: "close",
      label: t("pane.close"),
      icon: <X weight="bold" className="size-3" />,
      danger: true,
      disabled: count <= 1,
      onSelect: () => onClose(pane.id),
    },
  ];

  return (
    <div
      data-pane-cell={pane.id}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background",
        minimal
          ? "rounded-none border-0"
          : "rounded-lg border border-border/70",
        dragging && "border-foreground/30 opacity-60",
      )}
    >
      <div
        data-tauri-drag-region={minimal ? "" : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        className={cn(
          "flex shrink-0 items-center gap-1 px-1",
          minimal
            ? "h-6 border-b border-border/40 bg-background/80"
            : "h-7 border-b border-border/70 bg-card/50",
        )}
      >
        <div
          data-tauri-drag-region={minimal ? "" : undefined}
          onPointerDown={(event) => {
            if (!canDrag || event.button !== 0) return;
            if (
              (event.target as HTMLElement).closest(
                "button, [role='menu'], a, input, textarea",
              )
            ) {
              return;
            }
            event.preventDefault();
            onPointerDragStart(pane.id, event.clientX, event.clientY);
          }}
          title={canDrag ? t("pane.drag") : undefined}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded px-0.5",
            canDrag && "cursor-grab touch-none select-none active:cursor-grabbing",
          )}
        >
          <DotsSixVertical className="size-3 shrink-0 text-muted-foreground/60" />
          {pane.kind === "chat" ? (
            <ChatCircleDots
              data-tauri-drag-region={minimal ? "" : undefined}
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : (
            <TerminalWindow
              data-tauri-drag-region={minimal ? "" : undefined}
              className="size-3 shrink-0 text-muted-foreground"
            />
          )}
          <span
            data-tauri-drag-region={minimal ? "" : undefined}
            className="min-w-0 truncate text-[calc(10.5px*var(--font-scale))] font-medium text-foreground/90"
          >
            {label}
          </span>
        </div>

        {pane.kind === "chat" ? (
          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("cersei:chat-search", {
                  detail: { paneId: pane.id },
                }),
              )
            }
            title={t("chat.search")}
            aria-label={t("chat.search")}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <MagnifyingGlass className="size-3" />
          </button>
        ) : null}

        {pane.kind === "terminal" ? (
          <>
            <span
              title={statusLabel}
              aria-label={statusLabel}
              className="relative flex size-1.5 shrink-0"
            >
              {status === "connecting" ? (
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-amber-500 opacity-40" />
              ) : null}
              <span
                className={cn(
                  "relative inline-flex size-1.5 rounded-full",
                  statusTone,
                )}
              />
            </span>
            <button
              type="button"
              onClick={() => setClearTick((current) => current + 1)}
              className="h-5 shrink-0 rounded border border-border/80 bg-background px-1 text-[calc(9.5px*var(--font-scale))] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {t("terminal.clear")}
            </button>
          </>
        ) : null}

        <span
          title={
            count >= MAX_PANES
              ? t("pane.limit", { count: MAX_PANES })
              : undefined
          }
          className="shrink-0 font-mono text-[calc(8.5px*var(--font-scale))] text-muted-foreground/60"
        >
          {count}/{MAX_PANES}
        </span>

        {count < MAX_PANES ? (
          <div className="flex shrink-0 items-center">
            <SplitMenu
              orientation="row"
              onAdd={(kind) => onAdd(pane.id, "row", kind)}
            />
            <SplitMenu
              orientation="column"
              onAdd={(kind) => onAdd(pane.id, "column", kind)}
            />
          </div>
        ) : null}

        {count > 1 ? (
          <button
            type="button"
            onClick={() => onClose(pane.id)}
            title={t("pane.close")}
            aria-label={t("pane.close")}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-rose-500 hover:text-white"
          >
            <X weight="bold" className="size-2.5" />
          </button>
        ) : null}
      </div>

      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-hidden",
          !minimal && "rounded-b-lg",
        )}
      >
        {pane.kind === "chat" ? (
          <ChatView
            tabId={pane.id}
            sessionId={pane.sessionId}
            workspacePath={workspacePath}
            agentId={pane.agentId}
            onAgentChange={(id) => onAgentChange(pane.id, id)}
            minimal={minimal}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            onWorkspaceChange={onWorkspaceChange}
            onNewWorkspace={onNewWorkspace}
          />
        ) : (
          <Suspense fallback={null}>
            <TerminalView
              sessionId={pane.id}
              title={label}
              workspacePath={workspacePath}
              chrome={false}
              clearSignal={clearTick}
              onStatus={(next) => onTerminalStatus(pane.id, next)}
            />
          </Suspense>
        )}
      </div>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t("pane.menu")}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      ) : null}

      {activeDrop && hover ? (
        <div className="pointer-events-none absolute inset-0 z-20 rounded-lg">
          <div
            className={cn(
              "absolute rounded-md border-2 border-dashed border-foreground/35 bg-foreground/[0.06]",
              EDGE_PLACEMENT[hover.edge],
            )}
          />
          <span className="absolute inset-0 grid place-items-center">
            <span className="rounded-md border border-border bg-popover/95 px-2 py-1 text-[calc(10px*var(--font-scale))] font-medium text-foreground shadow-md">
              {t("pane.drop")}
            </span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

function PaneTree(props: TreeProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  if (props.node.type === "leaf") {
    return <PaneCell {...props} pane={props.node} />;
  }

  const node = props.node;
  const sizes =
    node.sizes && node.sizes.length === node.children.length
      ? node.sizes
      : node.children.map(() => 1);

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex min-h-0 min-w-0 flex-1",
        node.orientation === "row" ? "flex-row" : "flex-col",
      )}
    >
      {node.children.map((child, index) => (
        <Fragment key={child.id}>
          {index > 0 ? (
            <SplitDivider
              orientation={node.orientation}
              index={index - 1}
              sizes={sizes}
              containerRef={containerRef}
              onResize={(next) => props.onResize(node.id, next)}
            />
          ) : null}
          <div
            style={{ flexGrow: sizes[index], flexBasis: 0 }}
            className="flex min-h-0 min-w-0"
          >
            <PaneTree {...props} node={child} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

export function PaneLayout({
  layout,
  workspacePath,
  onChange,
  minimal = false,
  workspaces,
  activeWorkspaceId,
  onWorkspaceChange,
  onNewWorkspace,
}: PaneLayoutProps) {
  const { t, isRTL } = useI18n();
  const [dragId, setDragId] = useState<string | null>(null);
  const [hover, setHover] = useState<HoverState>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number; label: string } | null>(null);
  const [terminalStatuses, setTerminalStatuses] = useState<
    Record<string, TerminalStatus>
  >({});

  const dragStartRef = useRef<{
    id: string;
    x: number;
    y: number;
    active: boolean;
  } | null>(null);
  const hoverRef = useRef<HoverState>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const count = countPanes(layout);

  const setHoverState = (next: HoverState) => {
    hoverRef.current = next;
    setHover(next);
  };

  const paneLabel = (id: string) => {
    const pane = findPane(layoutRef.current, id);
    if (!pane) return "";
    return pane.title ?? (pane.titleKey ? t(pane.titleKey) : "");
  };

  const beginDrag = (id: string, x: number, y: number) => {
    dragStartRef.current = { id, x, y, active: false };
    setDragId(id);
    setGhost(null);
    setHoverState(null);
  };

  const moveDrag = (x: number, y: number) => {
    const start = dragStartRef.current;
    if (!start) return;

    if (!start.active) {
      if (Math.hypot(x - start.x, y - start.y) < 4) return;
      start.active = true;
      document.body.style.userSelect = "none";
    }

    setGhost({ x, y, label: paneLabel(start.id) });

    const node = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-pane-cell]");
    const targetId = node?.getAttribute("data-pane-cell");
    if (!node || !targetId || targetId === start.id) {
      setHoverState(null);
      return;
    }
    setHoverState({ id: targetId, edge: edgeAt(x, y, node.getBoundingClientRect()) });
  };

  const finishDrag = () => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    document.body.style.userSelect = "";
    setDragId(null);
    setGhost(null);

    if (start?.active) {
      const target = hoverRef.current;
      if (target) {
        onChange(
          movePane(
            layoutRef.current,
            start.id,
            target.id,
            insertionForEdge(target.edge, isRTL),
          ),
        );
      }
    }
    setHoverState(null);
  };

  const moveRef = useRef(moveDrag);
  moveRef.current = moveDrag;
  const finishRef = useRef(finishDrag);
  finishRef.current = finishDrag;

  useEffect(() => {
    if (!dragId) return;

    const onMove = (event: PointerEvent) =>
      moveRef.current(event.clientX, event.clientY);
    const onUp = () => finishRef.current();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      dragStartRef.current = null;
      document.body.style.userSelect = "";
      setDragId(null);
      setGhost(null);
      setHoverState(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dragId]);

  const handleAdd = (
    targetId: string,
    orientation: "row" | "column",
    kind: PaneKind,
  ) => {
    if (count >= MAX_PANES) return;
    const pane = createPane({
      kind,
      titleKey: kind === "chat" ? "session.new" : "session.newTerminal",
    });
    onChange(splitPane(layout, targetId, orientation, pane));
  };

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1", minimal ? "p-0" : "p-1.5")}>
      <PaneTree
        node={layout}
        workspacePath={workspacePath}
        count={count}
        dragId={dragId}
        hover={hover}
        terminalStatuses={terminalStatuses}
        minimal={minimal}
        workspaces={workspaces}
        activeWorkspaceId={activeWorkspaceId}
        onWorkspaceChange={onWorkspaceChange}
        onNewWorkspace={onNewWorkspace}
        onTerminalStatus={(id, status) =>
          setTerminalStatuses((current) =>
            current[id] === status ? current : { ...current, [id]: status },
          )
        }
        onPointerDragStart={beginDrag}
        onAdd={handleAdd}
        onClose={(id) => {
          const pane = findPane(layout, id);
          if (pane?.kind === "terminal") disposeTerminal(id);
          if (pane?.kind === "chat") {
            void agentClose(resolveAgentSessionId(id, pane.sessionId)).catch(
              () => {},
            );
          }
          setTerminalStatuses((current) => {
            if (!(id in current)) return current;
            const next = { ...current };
            delete next[id];
            return next;
          });
          const next = removePane(layout, id);
          if (next) onChange(next);
        }}
        onResize={(splitId, sizes) =>
          onChange(resizeSplit(layout, splitId, sizes))
        }
        onAgentChange={(id, agentId) =>
          onChange(updatePane(layout, id, { agentId }))
        }
      />

      {ghost ? (
        <div
          className="pointer-events-none fixed z-[100] max-w-56 truncate rounded-md border border-border bg-popover/95 px-2.5 py-1 text-[calc(11px*var(--font-scale))] font-medium text-foreground shadow-xl"
          style={{ left: ghost.x + 12, top: ghost.y + 12 }}
        >
          {ghost.label}
        </div>
      ) : null}
    </div>
  );
}
