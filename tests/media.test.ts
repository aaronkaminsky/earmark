import { expect, test } from "vitest";
import { expectsCreators, isReading, MEDIA_TYPES, mediaTypeLabel, SERIES_TYPES } from "../app/lib/media";

test("books and graphic novels are reading and expect creators; films, shows and podcasts are not", () => {
  expect(MEDIA_TYPES.filter(isReading)).toEqual(["book", "graphic_novel"]);
  expect(MEDIA_TYPES.filter(expectsCreators)).toEqual(["book", "graphic_novel"]);
});

test("media type labels", () => {
  expect(SERIES_TYPES.map(mediaTypeLabel)).toEqual(["Book", "Graphic novel", "Movie", "TV", "Podcast", "Mixed"]);
});
