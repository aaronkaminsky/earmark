// The book page's field saves, as the browser sees them. The saving itself is in book-edits.server.ts.

/** Form fields that a later save can post, such as the ones that undo a save. */
export type Fields = Record<string, string>;

/** `offer`: a Hardcover book the user may switch the match to. `book`: the library book in the way. */
export type EditResult = { ok: true; saved: string; undo?: Fields; offer?: { bookId: string; title: string } } | { error: string; book?: BookRef };
export type BookRef = { id: number; title: string };

/** Something the user can put right, shown beside the field. */
export class Refused extends Error {
  constructor(message: string, readonly book?: BookRef) { super(message); }
}

export const EDIT_INTENTS: ReadonlySet<string> = new Set([
  "set_title", "set_type", "set_published", "set_collection", "set_plot",
  "set_tagline", "set_pages", "add_tag", "remove_tag", "set_tags",
  "add_edition", "set_isbn", "set_format", "remove_edition",
  "set_match", "unlink_match", "restore_match",
  "add_creator", "remove_creator", "set_creator_role",
  "add_to_series", "set_series_membership", "remove_from_series",
  "add_story", "remove_story", "restore_stories", "add_story_to_library", "undo_story_book", "restore_statuses",
]);

export const FORMATS = ["print", "ebook", "audiobook", "other"] as const;

export const MEDIA_TYPES = ["book", "movie", "tv", "podcast"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];
