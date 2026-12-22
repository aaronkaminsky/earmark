/** Tracks which of several overlapping async calls started last, so stale ones can drop their result. */
export function createLatest() {
  let current = 0;
  return {
    next: () => ++current,
    isLatest: (id: number) => id === current,
  };
}
