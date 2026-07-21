import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "rounded-xl bg-white p-4",
        "shadow-card",
        "dark:bg-gray-900 dark:shadow-card-dark",
        className,
      )}
    >
      {children}
    </div>
  );
}
