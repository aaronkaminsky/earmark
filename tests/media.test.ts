import { expect, test } from "vitest";
import { expectsCreators, mediaTypeLabel } from "../app/lib/media";

test("only books expect creators", () => {
  expect(expectsCreators("book")).toBe(true);
  for (const t of ["movie", "tv", "podcast"]) expect(expectsCreators(t)).toBe(false);
});

test("media type labels", () => {
  expect(["book", "movie", "tv", "podcast"].map(mediaTypeLabel)).toEqual(["Book", "Movie", "TV", "Podcast"]);
});
