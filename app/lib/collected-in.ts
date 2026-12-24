import type { LibraryStatus } from "./import.server";

/** A collection in the library that holds a book, and what the user did with it. */
export type CollectedIn = { workId: number; title: string; status: LibraryStatus | null };
