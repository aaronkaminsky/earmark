// Release dates are YYYY-MM-DD text. No server imports here, so components can format them.

/** `raw` when it is a real calendar date, else null. */
export function parseReleaseDate(raw: string | null | undefined): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw ? raw : null;
}

/** A provider's date. Hardcover writes "some time in 2030" as 2030-01-01, so January 1 is no date. */
export function providerReleaseDate(raw: string | null | undefined): string | null {
  const d = parseReleaseDate(raw);
  return d?.endsWith("-01-01") ? null : d;
}

/** "May 4, 2027". UTC on both sides, so the day never shifts with the timezone. */
export function formatReleaseDate(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}
