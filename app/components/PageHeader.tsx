import type { ReactNode } from "react";

export function PageHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-balance text-2xl font-serif font-semibold text-gray-900 dark:text-gray-50">{title}</h1>
      {action}
    </div>
  );
}
