import { useEffect, useRef } from "react";
import { WarningCircle, X } from "@phosphor-icons/react";
import { useI18n } from "@/lib/i18n";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { cn } from "@/lib/utils";

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

/**
 * In-app replacement for `window.confirm`. The native prompt is unthemed and
 * interrupts the window, so destructive actions ask here instead.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = "danger",
  busy = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label={cancelLabel ?? t("common.cancel")}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-background/70 backdrop-blur-[2px]"
      />

      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        className="animate-rise relative w-full max-w-[420px] overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[0_24px_80px_-24px_rgba(0,0,0,0.45)] ring-1 ring-inset ring-white/[0.04] dark:ring-white/[0.03]"
      >
        <div className="flex items-start gap-3.5 px-5 py-4">
          <span
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-xl ring-1 ring-inset",
              tone === "danger"
                ? "bg-rose-500/10 text-rose-600 ring-rose-500/15 dark:text-rose-400"
                : "bg-foreground/[0.045] text-foreground/70 ring-foreground/[0.05]",
            )}
          >
            <WarningCircle weight="duotone" className="size-4.5" />
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 className="font-heading text-[calc(13.5px*var(--font-scale))] font-semibold">
              {title}
            </h2>
            {description ? (
              <p className="mt-1 text-[calc(11.5px*var(--font-scale))] leading-5 text-muted-foreground/80">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={cancelLabel ?? t("common.cancel")}
            className="grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <X weight="bold" className="size-3" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border/50 bg-foreground/[0.02] px-4 py-2.5">
          <button
            ref={cancelRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-8 rounded-lg px-3 text-[calc(10.5px*var(--font-scale))] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.05] hover:text-foreground disabled:opacity-50"
          >
            {cancelLabel ?? t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={cn(
              "h-8 rounded-lg px-3 text-[calc(10.5px*var(--font-scale))] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
              tone === "danger"
                ? "bg-rose-600 text-white hover:bg-rose-500"
                : "bg-foreground text-background hover:opacity-90",
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
