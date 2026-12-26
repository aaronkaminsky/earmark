import { isWatching } from "./media";
import { STATUS_LABEL } from "./merge-entries";

const STATUS_LABELS: Record<string, string> = {
  want_to_read: "want to read",
  in_progress: "in progress",
  read: "read",
  abandoned: "abandoned",
  excluded: "excluded",
};

const WATCHED: Record<string, string> = { want_to_read: "Want to watch", in_progress: "Watching", read: "Watched" };

/** A status in the words of its type: a book is read, a film or a season watched. */
export function statusWord(status: string | null, mediaType: string, style: "lower" | "title" = "lower"): string {
  const watched = isWatching(mediaType);
  const word = status == null ? (watched ? "Not watched" : "Not read")
    : (watched ? WATCHED[status] : undefined) ?? (STATUS_LABEL as Record<string, string>)[status] ?? status;
  return style === "title" ? word : word.toLowerCase();
}

export const statusLabel = (status: string | null) => (status == null ? "not read" : STATUS_LABELS[status] ?? status);
