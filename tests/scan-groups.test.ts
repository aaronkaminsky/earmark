import { expect, test } from "vitest";
import { keepInPlace } from "../app/lib/scan-groups";

const groups = () => [
  { key: "no_match", items: [{ id: 1 }, { id: 3 }] },
  { key: "added", items: [{ id: 2 }, { id: 4 }] },
  { key: "set_aside", items: [] as { id: number }[] },
];
const ids = (g: { key: string; items: { id: number }[] }[]) => Object.fromEntries(g.map((x) => [x.key, x.items.map((i) => i.id)]));

test("a row settled from its own search stays in its group and order; other added rows don't move", () => {
  expect(ids(keepInPlace(groups(), new Map([[2, "no_match"]])))).toEqual({ no_match: [1, 2, 3], added: [4], set_aside: [] });
  expect(ids(keepInPlace(groups(), new Map([[4, "set_aside"]])))).toEqual({ no_match: [1, 3], added: [2], set_aside: [4] });
});

test("a row still waiting, because its add failed, is left where it is and shown once", () => {
  expect(ids(keepInPlace(groups(), new Map([[1, "no_match"]])))).toEqual({ no_match: [1, 3], added: [2, 4], set_aside: [] });
});
