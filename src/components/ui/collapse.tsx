import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Collapse({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("collapse-grid", open && "is-open", className)}
      aria-hidden={!open}
      inert={!open}
    >
      <div>{children}</div>
    </div>
  );
}
