import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "rounded-xl bg-white p-4",
        "shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_16px_-4px_rgba(0,0,0,0.08)]",
        "dark:bg-gray-900 dark:shadow-[0_1px_2px_rgba(0,0,0,0.3),0_8px_16px_-4px_rgba(0,0,0,0.4)]",
        className,
      )}
    >
      {children}
    </div>
  );
}
