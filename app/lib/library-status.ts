import type { LibraryStatus } from "./import.server";

/**
 * Client-safe: both /scan routes render these in component code, which cannot
 * import a *.server module. `import.server` is referenced for its type only, and
 * type imports are erased before the client bundle is built.
 */
export const LIBRARY_STATUSES = [
  "want_to_read", "in_progress", "read", "abandoned", "excluded",
] as const satisfies readonly LibraryStatus[];

/** What a scan offers. `excluded` is a valid status but not a thing you choose off a shelf. */
export const SCAN_STATUSES = [
  "read", "in_progress", "want_to_read", "abandoned",
] as const satisfies readonly LibraryStatus[];

export function isLibraryStatus(v: string): v is LibraryStatus {
  return (LIBRARY_STATUSES as readonly string[]).includes(v);
}
