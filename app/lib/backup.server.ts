export type Retention = { daily: number; monthly: number };

export const SNAPSHOT_RE = /^app-(\d{6})\d{2}-\d{6}\.db$/;

export function snapshotName(now: Date): string {
  const p = (v: number) => String(v).padStart(2, "0");
  return `app-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.db`;
}

export function validateRetention(r: Retention): void {
  for (const [tier, count] of Object.entries(r)) {
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`retention.${tier} must be a non-negative integer, got ${count}`);
    }
  }
  if (r.daily === 0 && r.monthly === 0) {
    throw new Error("retention.daily and retention.monthly cannot both be 0: that would delete every snapshot");
  }
}

/**
 * The snapshots to keep: the newest `daily`, plus the earliest snapshot of each of the newest
 * `monthly` calendar months that have one. Earliest, not latest, so a month's representative
 * never moves forward onto data that was damaged later in that month.
 */
export function selectKeep(names: string[], r: Retention): Set<string> {
  validateRetention(r);
  // The timestamp format sorts lexically, so ascending name order is chronological.
  const snapshots = names.filter((name) => SNAPSHOT_RE.test(name)).sort();
  const keep = new Set(r.daily > 0 ? snapshots.slice(-r.daily) : []);
  const earliestByMonth = new Map<string, string>();
  for (const name of snapshots) {
    const month = SNAPSHOT_RE.exec(name)![1];
    if (!earliestByMonth.has(month)) earliestByMonth.set(month, name);
  }
  const months = [...earliestByMonth.keys()].sort();
  for (const month of r.monthly > 0 ? months.slice(-r.monthly) : []) keep.add(earliestByMonth.get(month)!);
  return keep;
}
