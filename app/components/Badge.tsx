import type { ReactNode } from "react";
import { cn } from "../lib/cn";

const TONE_STYLES: Record<string, string> = {
  want_to_read: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  paused: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  seen: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  in_progress: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  read: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  active: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  added: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300",
  abandoned: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  dropped: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  dismissed: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
  excluded: "bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400",
  new: "bg-orange-100 text-orange-700 dark:bg-orange-900 dark:text-orange-300",
  accent: "bg-orange-600 text-white dark:bg-orange-500",
  neutral: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
};

export function Badge({
  children,
  tone,
  className,
}: {
  children: ReactNode;
  tone?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums",
        TONE_STYLES[tone ?? "neutral"] ?? TONE_STYLES.neutral,
        className,
      )}
    >
      {children}
    </span>
  );
}
