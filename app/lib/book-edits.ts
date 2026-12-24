// The book page's field saves, as the browser sees them. The saving itself is in book-edits.server.ts.

/** Form fields that a later save can post, such as the ones that undo a save. */
export type Fields = Record<string, string>;

export type EditResult = { ok: true; saved: string; undo?: Fields } | { error: string };

export const EDIT_INTENTS: ReadonlySet<string> = new Set([
  "set_title", "set_type", "set_published", "set_collection", "set_plot",
  "add_creator", "remove_creator", "set_creator_role",
  "add_to_series", "set_series_membership", "remove_from_series",
]);

export const MEDIA_TYPES = ["book", "movie", "tv", "podcast"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];
