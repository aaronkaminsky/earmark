import { useState } from "react";

/** Ticked rows in a list, with the state of its "Select all" box. A row that leaves the list is no longer ticked. */
export function useSelection(ids: number[]) {
  const [raw, setSelected] = useState<ReadonlySet<number>>(new Set());
  const selected = new Set([...raw].filter((id) => ids.includes(id)));
  if (selected.size !== raw.size) setSelected(selected);
  const count = selected.size;
  const all = ids.length > 0 && count === ids.length;
  return {
    selected, count, all,
    some: count > 0 && !all,
    toggle: (id: number) => setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    }),
    toggleAll: () => setSelected(all ? new Set() : new Set(ids)),
  };
}
