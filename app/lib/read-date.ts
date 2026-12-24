// When a book was read, as text: YYYY, YYYY-MM or YYYY-MM-DD, as precise as the user knows. Client-safe.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const FULL = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");

/** The computer's own calendar day: a book finished in the evening was not finished tomorrow. */
export function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Older readings are stored as timestamps; those become their local day. */
export const readDay = (stored: string): string => (stored.includes("T") ? localDay(new Date(stored)) : stored);

function monthNumber(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, "");
  const i = w === "sept" ? 8 : MONTHS.indexOf(w);
  return (i >= 0 ? i : FULL.indexOf(w)) + 1;
}

function parts(raw: string): [year: number, month?: number, day?: number] | null {
  const t = raw.trim().replace(/\s+/g, " ");
  let m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(t);
  if (m) return m[3] ? [+m[1], +m[2], +m[3]] : m[2] ? [+m[1], +m[2]] : [+m[1]];
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) return [+m[3], +m[1], +m[2]];
  if ((m = /^([a-z]+\.?) (\d{4})$/i.exec(t))) return [+m[2], monthNumber(m[1])];
  if ((m = /^([a-z]+\.?) (\d{1,2}),? (\d{4})$/i.exec(t))) return [+m[3], monthNumber(m[1]), +m[2]];
  if ((m = /^(\d{1,2}) ([a-z]+\.?),? (\d{4})$/i.exec(t))) return [+m[3], monthNumber(m[2]), +m[1]];
  return null;
}

/** A year, a month or a day that really exists, however it was typed. */
export function calendarDate(raw: string): { year: number; month?: number; day?: number } | null {
  const p = parts(raw);
  if (!p) return null;
  const [year, month, day] = p;
  if (month !== undefined && (month < 1 || month > 12)) return null;
  if (month !== undefined && day !== undefined && (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate())) return null;
  return { year, month, day };
}

export function parseReadDate(raw: string, today = localDay()): { date: string } | { error: string } {
  const d = calendarDate(raw);
  if (!d || d.year < 1900) return { error: "Enter a year, month or day, like 2024, Mar 2024 or Mar 12, 2024." };
  const date = [String(d.year), ...[d.month, d.day].flatMap((n) => (n === undefined ? [] : [pad(n)]))].join("-");
  return date > today.slice(0, date.length) ? { error: "That date hasn't happened yet." } : { date };
}

/** "Mar 12, 2024", "Mar 2024" or "2024". */
export function formatReadDate(date: string): string {
  const [y, m, d] = date.split("-");
  if (!m) return y;
  return new Date(`${y}-${m}-${d ?? "01"}T00:00:00Z`).toLocaleDateString("en-US",
    { year: "numeric", month: "short", ...(d ? { day: "numeric" } : {}), timeZone: "UTC" });
}
