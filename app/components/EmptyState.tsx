import type { LucideIcon } from "lucide-react";
import { cn } from "../lib/cn";

export function EmptyState({
  icon: Icon,
  message,
  className,
}: {
  icon: LucideIcon;
  message: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border border-dashed border-gray-300 py-12",
        "text-center text-gray-500 dark:border-gray-700 dark:text-gray-400",
        className,
      )}
    >
      <Icon className="h-8 w-8" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}
