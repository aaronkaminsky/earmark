/** Puts rows that have since been added back into the group they were settled from, in their old order. */
export function keepInPlace<K extends string, I extends { id: number }, G extends { key: K; items: I[] }>(
  groups: G[], kept: ReadonlyMap<number, K>,
): G[] {
  if (!kept.size) return groups;
  const added = groups.find((g) => (g.key as string) === "added")?.items ?? [];
  const stays = added.filter((i) => kept.has(i.id));
  if (!stays.length) return groups;
  return groups.map((g) => {
    if ((g.key as string) === "added") return { ...g, items: g.items.filter((i) => !kept.has(i.id)) };
    const back = stays.filter((i) => kept.get(i.id) === g.key);
    return back.length ? { ...g, items: [...g.items, ...back].sort((a, b) => a.id - b.id) } : g;
  });
}
