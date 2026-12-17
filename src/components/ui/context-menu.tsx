import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

export type ContextMenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

type ContextMenuProps = {
  x: number;
  y: number;
  items: ContextMenuItem[];
  label: string;
  onClose: () => void;
};

/**
 * Cursor-positioned menu used by the tab strip and pane headers. It renders in
 * a portal-free fixed layer and clamps itself to the viewport, so a right-click
 * near an edge still shows every item.
 */
export function ContextMenu({ x, y, items, label, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const margin = 8;
    setPosition({
      left: Math.min(x, window.innerWidth - rect.width - margin),
      top: Math.min(y, window.innerHeight - rect.height - margin),
    });
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (
        event.key !== "ArrowDown" &&
        event.key !== "ArrowUp" &&
        event.key !== "Home" &&
        event.key !== "End"
      ) {
        return;
      }
      const items = [
        ...(ref.current?.querySelectorAll<HTMLButtonElement>(
          "button:not(:disabled)",
        ) ?? []),
      ];
      if (items.length === 0) return;
      event.preventDefault();
      const current = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      let next = 0;
      if (event.key === "ArrowDown") {
        next = current < 0 ? 0 : (current + 1) % items.length;
      } else if (event.key === "ArrowUp") {
        next =
          current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      } else if (event.key === "End") {
        next = items.length - 1;
      }
      items[next]?.focus();
    };
    const dismiss = () => onClose();

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [onClose]);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, []);

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      style={{ left: position.left, top: position.top }}
      className="fixed z-50 min-w-44 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xl shadow-black/20 dark:shadow-black/50"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          className={cn(
            "flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-[calc(11px*var(--font-scale))] font-medium transition-colors",
            "hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
            "disabled:pointer-events-none disabled:opacity-40",
            item.danger && "text-rose-600 dark:text-rose-400",
          )}
        >
          {item.icon ? (
            <span className="shrink-0 text-muted-foreground">{item.icon}</span>
          ) : null}
          {item.label}
        </button>
      ))}
    </div>
  );
}
