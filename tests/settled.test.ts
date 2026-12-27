import { expect, test } from "vitest";
import { dismissedLabel, keepPlaces, undoIdOf, type Settled } from "../app/lib/settled";

const key = (r: string) => r;
const gone = (rows: string[], after: string[], text = rows.join("+")): Settled<string> => ({ keys: rows, rows, after, text, scope: "", seen: 0 });
const show = (rows: string[], settled: Settled<string>[]) =>
  keepPlaces(rows, key, settled).map((i) => ("row" in i ? i.row : `[${i.settled.text}]`)).join(" ");

test("a line stands where its row was, first, middle or last", () => {
  expect(show(["b", "c"], [gone(["a"], [])])).toBe("[a] b c");
  expect(show(["a", "c"], [gone(["b"], ["a"])])).toBe("a [b] c");
  expect(show(["a", "b"], [gone(["c"], ["a", "b"])])).toBe("a b [c]");
  expect(show([], [gone(["a"], [])])).toBe("[a]");
});

test("lines keep their order however the rows were worked through", () => {
  expect(show(["a", "d"], [gone(["b"], ["a"]), gone(["c"], ["a", "b"])])).toBe("a [b] [c] d");
  expect(show(["a", "d"], [gone(["c"], ["a", "b"]), gone(["b"], ["a"])])).toBe("a [b] [c] d");
  expect(show(["c"], [gone(["b"], ["a"]), gone(["a"], [])])).toBe("[a] [b] c");
});

test("a row still in the list, or back in it after Undo, has no line", () => {
  expect(show(["a", "b"], [gone(["b"], ["a"])])).toBe("a b");
});

test("several rows settled at once leave one line, where the first of them was, once all have gone", () => {
  expect(show(["a", "d"], [gone(["b", "c"], ["a"])])).toBe("a [b+c] d");
  expect(show(["a", "c", "d"], [gone(["b", "c"], ["a"])])).toBe("a c d");
});

test("a line undoes its own action, not a newer one or an older one of the same name", () => {
  const s = { ...gone(["b"], []), text: 'Dismissed "Fog"', seen: 4 };
  expect(undoIdOf(s, [{ id: 6, label: 'Dismissed "Salt"' }, { id: 5, label: 'Dismissed "Fog"' }, { id: 3, label: 'Dismissed "Fog"' }])).toBe(5);
  expect(undoIdOf(s, [{ id: 6, label: 'Dismissed "Salt"' }, { id: 3, label: 'Dismissed "Fog"' }])).toBeNull();
});

test("a dismissal is named by its title, or counted", () => {
  expect(dismissedLabel(["Fog"])).toBe('Dismissed "Fog"');
  expect(dismissedLabel(["Fog", "Salt"])).toBe("Dismissed 2 finds");
});
