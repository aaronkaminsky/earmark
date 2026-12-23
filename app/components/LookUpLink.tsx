/** A web search for a book that has no page of its own yet. */
export function LookUpLink({ title, author }: { title: string; author: string | null }) {
  return (
    <a
      href={`https://www.google.com/search?q=${encodeURIComponent(`${title} ${author ?? ""}`.trim())}`}
      target="_blank" rel="noreferrer"
      className="text-xs text-gray-600 underline hover:text-orange-700 dark:text-gray-300 dark:hover:text-orange-400"
      aria-label={`Look up ${title} on the web (opens in a new tab)`}
    >
      Look up ↗
    </a>
  );
}
