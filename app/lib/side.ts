/** Which half of the library the pages show. Not `.server.ts`: the switch itself renders with it. */
export const SIDES = ["books", "screen", "both"] as const;
export type Side = (typeof SIDES)[number];

export const SIDE_LABEL: Record<Side, string> = { books: "Books", screen: "Movies & TV", both: "Both" };
/** What the Add link says. */
export const ADD_LABEL: Record<Side, string> = { books: "Add book", screen: "Add film/TV", both: "Add" };
export const isSide = (v: unknown): v is Side => (SIDES as readonly unknown[]).includes(v);

/** Where the matches are when the chosen side has none. */
export type Elsewhere = { side: Side; count: number };
