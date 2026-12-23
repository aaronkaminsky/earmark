import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// drizzle skips a migration stamped earlier than the last one applied, silently, and only on a database that
// already has the others. Tests start from an empty one, so they can't see it.
test("each migration is stamped later than the one before it", () => {
  const { entries } = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string; when: number }[] };
  const early = entries.filter((e, i) => i > 0 && e.when <= entries[i - 1].when).map((e) => e.tag);
  expect(early).toEqual([]);
});
