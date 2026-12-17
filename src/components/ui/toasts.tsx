import { createPortal } from "react-dom";
import { CheckCircle, Info, X, XCircle } from "@phosphor-icons/react";
import { dismissToast, useToasts, type ToastTone } from "@/lib/toast";
import { cn } from "@/lib/utils";

const TONE: Record<ToastTone, { icon: typeof CheckCircle; className: string }> = {
  success: { icon: CheckCircle, className: "text-emerald-500" },
  error: { icon: XCircle, className: "text-rose-500" },
  info: { icon: Info, className: "text-muted-foreground" },
};

/** Global toast stack, rendered above the footer. Mount once in App. */
export function ToastHost() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;

  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-10 z-[92] flex flex-col items-center gap-2 px-4">
      {toasts.map((item) => {
        const Icon = TONE[item.tone].icon;
        return (
          <div
            key={item.id}
            role="status"
            className="animate-rise pointer-events-auto flex max-w-[min(480px,90vw)] items-center gap-2 rounded-lg border border-border bg-popover px-3 py-2 text-[calc(12px*var(--font-scale))] text-popover-foreground shadow-xl"
          >
            <Icon weight="fill" className={cn("size-4 shrink-0", TONE[item.tone].className)} />
            <span className="min-w-0 flex-1 truncate" title={item.message}>
              {item.message}
            </span>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismissToast(item.id)}
              className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <X weight="bold" className="size-3" />
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
