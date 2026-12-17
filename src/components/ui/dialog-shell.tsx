import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type DialogShellProps = {
  open: boolean;
  onClose: () => void;
  /** Accessible label for the backdrop button. */
  closeLabel: string;
  className?: string;
  children: ReactNode;
};

/**
 * Shared overlay chrome for every modal dialog: one backdrop treatment, one
 * layer (z-70, above menus at z-50, below the command palette and image
 * viewer), centered panel. Focus trapping stays with `useFocusTrap` on the
 * panel element each dialog already owns.
 */
export function DialogShell({
  open,
  onClose,
  closeLabel,
  className,
  children,
}: DialogShellProps) {
  if (!open) return null;
  return (
    <div
      className={cn(
        "fixed inset-0 z-[70] flex items-center justify-center p-4",
        className,
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={closeLabel}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-background/70 backdrop-blur-[2px]"
      />
      {children}
    </div>
  );
}
