import { useState, type ReactNode } from "react";

/**
 * A read-first section: the heading and read view always show, and the edit form sits in a
 * <details> behind a quiet "Edit". `defaultOpen` is read once, at mount: if the prop flipped
 * later (a filter query leaving the URL after a redirect), React would remove `open` and snap
 * the section shut under the user. After mount the <details> is the user's.
 */
export function EditSection({ id, heading, defaultOpen, summary, children }: {
  id: string;
  heading: string;
  defaultOpen: boolean;
  summary: ReactNode;
  children: ReactNode;
}) {
  const [openAtMount] = useState(defaultOpen);
  return (
    <section aria-labelledby={`${id}-heading`} className="relative border-t border-gray-200 py-3 dark:border-gray-800">
      <h2 id={`${id}-heading`} className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
        {heading}
      </h2>
      <details open={openAtMount || undefined}>
        <summary
          aria-label={`Edit ${heading}`}
          className="absolute right-0 top-2.5 cursor-pointer list-none rounded px-1.5 py-0.5 text-xs font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100 [&::-webkit-details-marker]:hidden"
        >
          Edit
        </summary>
        <div className="mb-3 space-y-2 rounded-lg border border-gray-200 bg-white p-3 text-sm dark:border-gray-800 dark:bg-gray-900">
          {children}
        </div>
      </details>
      <div className="text-sm">{summary}</div>
    </section>
  );
}
