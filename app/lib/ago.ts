/** "just now", "1 minute ago", "12 minutes ago": for things under an hour old. */
export function minutesAgo(ms: number): string {
  const n = Math.floor(ms / 60_000);
  return n < 1 ? "just now" : n === 1 ? "1 minute ago" : `${n} minutes ago`;
}
