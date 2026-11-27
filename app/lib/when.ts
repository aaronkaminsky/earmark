/**
 * A UTC SQLite timestamp ("YYYY-MM-DD HH:MM:SS") as a short date ("Nov 22") and a full one for the
 * hover ("Sun, Nov 22, 2026, 3:14 PM"), in `timeZone` or, by default, the runtime's local zone.
 */
export function formatWhen(at: string, timeZone?: string): { iso: string; short: string; full: string } {
  const d = new Date(`${at.replace(" ", "T")}Z`);
  return {
    iso: d.toISOString(),
    short: d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone }),
    full: d.toLocaleString("en-US", {
      weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone,
    }),
  };
}
