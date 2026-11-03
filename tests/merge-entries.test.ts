import { describe, expect, test } from "vitest";
import {
  combineEntries, combineSeriesLinks, eventsText, removalSummaryText,
  type EntryLike, type WorkSnapshot,
} from "../app/lib/merge-entries";

const e = (status: EntryLike["status"], extra: Partial<EntryLike> = {}): EntryLike => ({
  status, rating: null, notes: null, statusOverridden: false, ...extra,
});

describe("combineEntries status", () => {
  // Each pair is tried both ways round, so a rule of "kept always wins" or
  // "other always wins" fails at least one of them.
  test.each([
    ["excluded", "read", "read"],
    ["read", "excluded", "read"],
    ["want_to_read", "in_progress", "in_progress"],
    ["in_progress", "want_to_read", "in_progress"],
    ["abandoned", "want_to_read", "want_to_read"],
    ["want_to_read", "abandoned", "want_to_read"],
    ["excluded", "abandoned", "abandoned"],
    ["abandoned", "excluded", "abandoned"],
    ["in_progress", "read", "read"],
  ] as const)("kept %s + other %s -> %s", (kept, other, want) => {
    expect(combineEntries(e(kept), e(other))!.status).toBe(want);
  });

  test("a tie keeps the kept entry's statusOverridden", () => {
    const out = combineEntries(e("read", { statusOverridden: true }), e("read", { statusOverridden: false }))!;
    expect(out.statusOverridden).toBe(true);
    const flipped = combineEntries(e("read", { statusOverridden: false }), e("read", { statusOverridden: true }))!;
    expect(flipped.statusOverridden).toBe(false);
  });

  test("statusOverridden comes from the entry whose status won", () => {
    const out = combineEntries(e("excluded", { statusOverridden: true }), e("read", { statusOverridden: false }))!;
    expect(out).toMatchObject({ status: "read", statusOverridden: false });
  });
});

describe("combineEntries rating", () => {
  test("the kept rating wins over the other's", () => {
    expect(combineEntries(e("read", { rating: 2 }), e("read", { rating: 5 }))!.rating).toBe(2);
  });
  test("a null kept rating takes the other's", () => {
    expect(combineEntries(e("read"), e("read", { rating: 4 }))!.rating).toBe(4);
  });
  test("both null stays null", () => {
    expect(combineEntries(e("read"), e("read"))!.rating).toBeNull();
  });
});

describe("combineEntries notes", () => {
  test("different notes are joined, kept first, with a blank line", () => {
    expect(combineEntries(e("read", { notes: "mine" }), e("read", { notes: "theirs" }))!.notes).toBe("mine\n\ntheirs");
  });
  test("identical notes (after trimming) are not duplicated", () => {
    expect(combineEntries(e("read", { notes: " same " }), e("read", { notes: "same" }))!.notes).toBe("same");
  });
  test("whitespace-only notes count as none", () => {
    expect(combineEntries(e("read", { notes: "   " }), e("read", { notes: "theirs" }))!.notes).toBe("theirs");
    expect(combineEntries(e("read", { notes: "mine" }), e("read", { notes: "\n" }))!.notes).toBe("mine");
  });
  test("neither side has notes -> null", () => {
    expect(combineEntries(e("read", { notes: "" }), e("read"))!.notes).toBeNull();
  });
});

describe("combineEntries with a missing side", () => {
  test("only kept -> kept unchanged", () => {
    const kept = e("abandoned", { rating: 3, notes: " raw " });
    expect(combineEntries(kept, null)).toEqual(kept);
  });
  test("only other -> other unchanged", () => {
    const other = e("in_progress", { rating: 1, notes: "x" });
    expect(combineEntries(null, other)).toEqual(other);
  });
  test("both null -> null", () => {
    expect(combineEntries(null, null)).toBeNull();
  });
});

describe("combineSeriesLinks", () => {
  test("the kept position wins, a null kept position takes the other's, and other-only series are appended", () => {
    const out = combineSeriesLinks(
      [
        { seriesId: 1, seriesName: "A", position: 2 },
        { seriesId: 2, seriesName: "B", position: null },
      ],
      [
        { seriesId: 3, seriesName: "C", position: 7 },
        { seriesId: 2, seriesName: "B", position: 5 },
        { seriesId: 1, seriesName: "A", position: 9 },
      ],
    );
    expect(out).toEqual([
      { seriesId: 1, seriesName: "A", position: 2 },
      { seriesId: 2, seriesName: "B", position: 5 },
      { seriesId: 3, seriesName: "C", position: 7 },
    ]);
  });

  test("does not mutate its inputs", () => {
    const kept = [{ seriesId: 2, seriesName: "B", position: null }];
    combineSeriesLinks(kept, [{ seriesId: 2, seriesName: "B", position: 5 }]);
    expect(kept[0].position).toBeNull();
  });
});

describe("display text", () => {
  test("eventsText", () => {
    expect(eventsText(0, null)).toBe("no read events");
    expect(eventsText(1, null)).toBe("1 read event");
    expect(eventsText(2, "2021-04-03T10:00:00.000Z")).toBe("2 read events, last 2021-04-03");
  });

  test("removalSummaryText lists status, events, series and editions", () => {
    const s: WorkSnapshot = {
      id: 1, title: "T", mediaType: "book", firstPublicationYear: null, authors: [],
      isbns: ["9780000000001"], editionCount: 1,
      entry: { status: "read", rating: null, notes: null, statusOverridden: false },
      eventCount: 2, lastReadAt: "2021-04-03",
      series: [
        { seriesId: 1, seriesName: "The Thursday Murder Club", position: 2 },
        { seriesId: 2, seriesName: "Loose", position: null },
      ],
      links: [],
    };
    expect(removalSummaryText(s)).toBe(
      "status Read · 2 read events, last 2021-04-03 · The Thursday Murder Club #2 · Loose · 1 edition (9780000000001)",
    );
    expect(removalSummaryText({ ...s, entry: null, eventCount: 0, lastReadAt: null, series: [], isbns: [], editionCount: 0 }))
      .toBe("no library status · no read events · 0 editions");
  });
});
