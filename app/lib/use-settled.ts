import { useEffect, useRef, useState } from "react";
import { useRouteLoaderData } from "react-router";
import type { loader as shellLoader } from "../routes/_app";
import { keepPlaces, type Placed, type Settled } from "./settled";
import { quietly } from "./save-notice";

/** What the page's shell knows of Undo, and which side is showing. */
export const useShell = () => useRouteLoaderData<typeof shellLoader>("routes/_app");

/**
 * A list whose rows leave a line behind when you deal with them. Call `settle` as the row's form is sent: once the row
 * is out of the list the line takes its place, until the page is left, its filter (`scope`) changes, or the row is back.
 */
export function useSettled<T>(rows: T[], keyOf: (row: T) => string, scope = ""): { items: Placed<T>[]; settle: (rows: T[], text: string) => void } {
  const shell = useShell();
  const here = `${shell?.side ?? ""} ${scope}`;
  const [settled, setSettled] = useState<Settled<T>[]>([]);
  const items = keepPlaces(rows, keyOf, settled.filter((s) => s.scope === here));

  const gone = useRef(new Set<Settled<T>>());
  const present = rows.map(keyOf).join("\n");
  useEffect(() => {
    const keys = new Set(present.split("\n"));
    const back = settled.filter((s) => s.keys.some((k) => keys.has(k)) && gone.current.has(s));
    for (const s of settled) if (!s.keys.some((k) => keys.has(k))) gone.current.add(s);
    if (back.length) setSettled((was) => was.filter((s) => !back.includes(s)));
  }, [present, settled]);

  const settle = (done: T[], text: string) => {
    if (!done.length) return;
    // The line says it, so the message at the foot of the page needn't.
    if (text) quietly(text);
    const keys = done.map(keyOf);
    const order = items.flatMap((i) => ("row" in i ? [i.key] : i.settled.keys));
    const after = order.slice(0, order.indexOf(keys[0]));
    setSettled((was) => [
      ...was.filter((s) => !s.keys.some((k) => keys.includes(k))),
      { keys, rows: done, after, text, scope: here, seen: shell?.undo.latest?.id ?? 0 },
    ]);
  };
  return { items, settle };
}
