import type { ReactNode, Ref } from "react";
import { cn } from "../lib/cn";

/**
 * Something on the page that opens a small panel under itself when pressed. A <details>, so it works without
 * JavaScript; `data-row-menu` makes Escape and a press elsewhere close it (see RowMenu, which the page also renders).
 */
export function PopPanel({ trigger, label, className, triggerClass, panelClass, ref, children }: {
  trigger: ReactNode; label?: string; className?: string; triggerClass?: string; panelClass?: string; ref?: Ref<HTMLDetailsElement>; children: ReactNode;
}) {
  return (
    <details ref={ref} data-row-menu className={cn("relative", className)}>
      <summary aria-label={label} className={cn("cursor-pointer list-none [&::-webkit-details-marker]:hidden", triggerClass)}>{trigger}</summary>
      <div className={cn("absolute left-0 z-10 mt-1 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-900 shadow-lg dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100", panelClass)}>
        {children}
      </div>
    </details>
  );
}
