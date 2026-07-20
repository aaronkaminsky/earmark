import type { SelectHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "min-h-10 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900",
        "focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/30",
        "dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100",
        className,
      )}
      {...props}
    />
  );
}
