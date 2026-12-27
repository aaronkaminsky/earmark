import { expect, test } from "vitest";
import { createTestDb } from "../app/db/client.server";
import { creator, follow, release, series } from "../app/db/schema";
import { mergeCreators } from "../app/lib/creators.server";
import { mergeSeries } from "../app/lib/series.server";

type State = "new" | "seen" | "added" | "dismissed";

/** Two follows that each found "Fog", merged: what is left of it. */
function merged(kind: "series" | "creator", kept: State, dropped: State) {
  const db = createTestDb();
  const table = kind === "series" ? series : creator;
  const [a, b] = ["Harbor", "Harbour"].map((name) => db.insert(table).values({ name }).returning().get().id);
  const find = (targetId: number, provider: string, state: State) => db.insert(release).values({
    followId: db.insert(follow).values({ targetType: kind, targetId }).returning().get().id,
    title: "Fog", provider, providerRef: "1", matchKey: "fog|mara quill", state,
  }).run();
  find(a, "openlibrary", kept);
  find(b, "googlebooks", dropped);
  (kind === "series" ? mergeSeries : mergeCreators)(db, a, b);
  return db.select().from(release).all().map((r) => [r.provider, r.state]);
}

for (const kind of ["series", "creator"] as const) {
  test(`merging two followed ${kind} keeps what was decided about a book both had found`, () => {
    expect(merged(kind, "new", "dismissed")).toEqual([["openlibrary", "dismissed"]]);
    expect(merged(kind, "seen", "added")).toEqual([["openlibrary", "added"]]);
    // The kept one's own answer stands, and an undecided one changes nothing.
    expect(merged(kind, "added", "dismissed")).toEqual([["openlibrary", "added"]]);
    expect(merged(kind, "dismissed", "new")).toEqual([["openlibrary", "dismissed"]]);
    expect(merged(kind, "seen", "new")).toEqual([["openlibrary", "seen"]]);
  });
}
