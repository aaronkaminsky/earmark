import type { SeriesMember } from "../providers/types";
import type { RawSeriesEntry } from "./series-match";

export type TrackMode = "volumes" | "issues";
export const TRACK_MODES = ["volumes", "issues"] as const satisfies readonly TrackMode[];
export type GroupKind = "main" | "spinoff" | "stories" | "other";
export type HiddenReason = "other edition" | "duplicate" | "few readers" | "box set" | "adaptation" | "placeholder" | "single issue";

/** Readers an entry needs to get its own row; a main-series representative has no minimum. */
export const MIN_READERS = 5;

/** A single comic issue ("Crowded #3", "Crossed +100, #7"); a compilation with such a title is a collected edition. */
const ISSUE_TITLE = /(^|[\s,])#\s*\d+(\.\d+)?\s*$/;
/** A collected volume's own number in its title ("Crowded, Vol. 2", "Volume 3"). */
const VOLUME_NUMBER = /\b(?:vol\.?|volume)\s*(\d+)\b/i;

/** Hardcover's "Untitled…" placeholder entries (e.g. "Untitled Hill 3 Of 3"), not real books. */
export const PLACEHOLDER = /^untitled\b/i;

/**
 * position: the main-series number (null outside the main group). groupPosition: the number shown in its group.
 * rescued: a hidden or tag-only member moved into Other because a library work claims it.
 */
export type GroupedMember = SeriesMember & {
  group: GroupKind; groupName: string | null; groupPosition: number | null; tags: string[]; rescued?: boolean;
  compilation: boolean; anthology: boolean; shown?: boolean;
};
export type SeriesGroup = { kind: GroupKind; name: string | null; members: GroupedMember[] };
/** tagged: entries shown only as a tag on another row (an anthology holding that row's story). */
export type SeriesGrouping = {
  groups: SeriesGroup[];
  hidden: { member: SeriesMember; reason: HiddenReason }[];
  tagged: SeriesMember[];
};

const BOX_SET = /\b(box(ed)?\s?set|boxset|series set|slipcase|omnibus|collection \d+\s*[-–]\s*\d+|books? \d+\s*[-–]\s*\d+|2-in-1)\b|\bcollection\W*$/i;

type Entry = {
  raw: RawSeriesEntry;
  title: string;
  readers: number;
  compilation: boolean;
  /** The entry's number in the main numbering (its own position, or the main sub-series'). */
  mainNo: number | null;
  anthology: boolean;
  bySeriesAuthors: boolean;
};

type Row = { entry: Entry; groupPosition: number | null; tags: string[] };

function normTitle(title: string): string {
  return title.toLowerCase().replace(/^the\s+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The normalized title without a subtitle (after ":" or " - ") or a trailing ", book N" / ", part N" / ", vol N". */
function baseTitle(title: string): string {
  return normTitle(title.split(/:| - /)[0].replace(/,\s*(book|part|vol\.?|volume)\s+\d+\s*$/i, ""));
}

type TitleKey = { full: string; base: string };
const titleKey = (title: string): TitleKey => ({ full: normTitle(title), base: baseTitle(title) });

/**
 * Two titles name the same book when one's base title is the other's whole title ("Revelation Space,
 * part 1" and "Revelation Space"). Two subtitled titles sharing only a base ("Locke & Key, Vol. 1:
 * Welcome to Lovecraft" and "Locke & Key: Heaven and Earth") are different books.
 */
function sameTitle(a: TitleKey, b: TitleKey): boolean {
  return a.full === b.base || a.base === b.full;
}

function isMainNumber(n: number | null): n is number {
  return n != null && Number.isInteger(n) && n >= 1;
}

function mostRead<T extends { readers: number }>(list: T[]): T | undefined {
  return list.reduce<T | undefined>((best, x) => (!best || x.readers > best.readers ? x : best), undefined);
}

/** The sub-series shared by the most entries (at least 2), used when the series has no numbering of its own. */
function mainSubSeries(entries: RawSeriesEntry[]): string | null {
  const counts = new Map<string, number>();
  for (const e of entries) for (const m of e.book.memberships) counts.set(m.seriesId, (counts.get(m.seriesId) ?? 0) + 1);
  let best: string | null = null;
  let bestCount = 1;
  for (const [id, n] of counts) if (n > bestCount) { best = id; bestCount = n; }
  return best;
}

function toMember(e: Entry, position: number | null): SeriesMember {
  const b = e.raw.book;
  return {
    externalId: String(b.id), title: b.title, authors: b.authors,
    position, releaseDate: b.releaseDate, releaseYear: b.releaseYear, coverUrl: b.coverUrl ?? null,
  };
}

function byGroupPosition(a: GroupedMember, b: GroupedMember): number {
  return (a.groupPosition ?? Infinity) - (b.groupPosition ?? Infinity) || a.title.localeCompare(b.title);
}

/**
 * Sorts a Hardcover series' entries into a main series, spinoffs, short stories and other books,
 * and hides the noise (other editions, translations, box sets, adaptations) with a reason.
 */
export function groupSeries(seriesId: string, allEntries: RawSeriesEntry[], mode: TrackMode,
  shown: ReadonlySet<string> = new Set()): SeriesGrouping {
  // Rule 1: in Volumes mode, single issues leave the grouping (unless put back), and where any did,
  // Hardcover's issue-based numbers give way to the volume number in a title.
  const issues = mode === "volumes"
    ? allEntries.filter((e) => ISSUE_TITLE.test(e.book.title) && !e.book.compilation && !shown.has(String(e.book.id)))
    : [];
  const entries = issues.length ? allEntries.filter((e) => !issues.includes(e)) : allEntries;
  // Hardcover's whole numbers left once the issues are gone, in order: 1, 6, 11 -> 1, 2, 3.
  // A put-back issue is listed, but outside the volume numbering.
  const isPutBackIssue = (e: RawSeriesEntry) => issues.length > 0 && ISSUE_TITLE.test(e.book.title) && !e.book.compilation;
  const rank = new Map([...new Set(entries.filter((e) => !isPutBackIssue(e)).map((e) => e.position).filter(isMainNumber))]
    .sort((a, b) => a - b).map((n, i) => [n, i + 1]));
  const titleNumber = (e: RawSeriesEntry): number | null => {
    if (!issues.length) return null;
    const m = VOLUME_NUMBER.exec(e.book.title);
    if (m) return Number(m[1]);
    return isMainNumber(e.position) ? rank.get(e.position)! : null;
  };
  const ownNumbering = entries.filter((e) => isMainNumber(e.position)).length >= 2;
  const mainSub = ownNumbering ? null : mainSubSeries(entries);
  const mainNumber = (e: RawSeriesEntry): number | null => {
    if (isPutBackIssue(e)) return null;
    const fromTitle = titleNumber(e);
    if (fromTitle != null) return fromTitle;
    if (ownNumbering || mainSub == null) return e.position;
    return e.book.memberships.find((m) => m.seriesId === mainSub)?.position ?? null;
  };

  const top = mostRead(entries.map((raw) => ({ raw, readers: raw.book.usersCount })));
  const seriesAuthors = new Set(top?.raw.book.authors ?? []);
  const all: Entry[] = entries.map((raw) => ({
    raw, title: raw.book.title, readers: raw.book.usersCount, compilation: raw.book.compilation,
    mainNo: mainNumber(raw),
    anthology: raw.book.authors.length === 0 || raw.book.authors.length >= 3,
    bySeriesAuthors: raw.book.authors.some((a) => seriesAuthors.has(a)),
  }));

  const isShown = (e: Entry) => shown.has(String(e.raw.book.id));
  const hidden: SeriesGrouping["hidden"] = [];
  const hide = (e: Entry, reason: HiddenReason) => hidden.push({ member: toMember(e, null), reason });
  for (const raw of issues) {
    hide({ raw, title: raw.book.title, readers: raw.book.usersCount, compilation: false, mainNo: null, anthology: false, bySeriesAuthors: false }, "single issue");
  }
  const tagged: SeriesMember[] = [];
  const placed = new Set<Entry>();

  // Rule 2: placeholders, box sets, and adaptations outside the whole main numbers (at one, rule 4 decides).
  const live: Entry[] = [];
  const wouldHide = new Set<Entry>();
  for (const e of all) {
    const noise = PLACEHOLDER.test(e.title) ? "placeholder" : BOX_SET.test(e.title) ? "box set"
      : !isMainNumber(e.mainNo) && !e.anthology && !e.bySeriesAuthors && !e.compilation ? "adaptation" : null;
    if (noise && isShown(e)) { live.push(e); wouldHide.add(e); }
    else if (noise) hide(e, noise);
    else live.push(e);
  }

  // Rule 4: one representative per whole main number. Anything but a box set (and, in Issues mode,
  // a compilation) is eligible; tiers: a non-compilation with MIN_READERS, then any entry with
  // MIN_READERS, then any entry; the most-read in the first non-empty tier wins.
  const byNumber = new Map<number, Entry[]>();
  for (const e of live) {
    if (!isMainNumber(e.mainNo)) continue;
    const list = byNumber.get(e.mainNo) ?? [];
    list.push(e);
    byNumber.set(e.mainNo, list);
  }
  const mainRows: Row[] = [];
  const shownLosers: Row[] = [];
  for (const [n, list] of byNumber) {
    for (const e of list) placed.add(e);
    const eligible = list.filter((e) => !wouldHide.has(e) && (mode === "volumes" || !e.compilation));
    const wellRead = eligible.filter((e) => e.readers >= MIN_READERS);
    const tiers = [wellRead.filter((e) => !e.compilation), wellRead, eligible];
    const rep = mostRead(tiers.find((t) => t.length > 0) ?? []);
    if (!rep) {
      for (const e of list) {
        if (isShown(e)) shownLosers.push({ entry: e, groupPosition: null, tags: [`#${n}`] });
        else hide(e, "other edition");
      }
      continue;
    }
    const tags: string[] = [];
    for (const e of list) {
      if (e === rep) continue;
      if (isShown(e)) shownLosers.push({ entry: e, groupPosition: null, tags: [`#${n}`] });
      else if (e.raw.book.authors.length >= 3 && e.readers >= MIN_READERS) {
        tags.push(`in the anthology ${e.title}`);
        tagged.push(toMember(e, null));
      }
      else hide(e, "other edition");
    }
    mainRows.push({ entry: rep, groupPosition: n, tags });
  }
  // Titles of kept rows: a later unnumbered or story entry with the same title (or base title) is a duplicate.
  const kept: TitleKey[] = mainRows.map((r) => titleKey(r.entry.title));
  const isDuplicate = (e: Entry) => kept.some((k) => sameTitle(k, titleKey(e.title)));
  const byReaders = (list: Entry[]) => [...list].sort((a, b) => b.readers - a.readers);

  // Rule 5: stories, from in-between numbers and leftover anthologies; the most-read of equal titles stays.
  const storyCandidates: Entry[] = [];
  for (const e of live) {
    if (placed.has(e)) continue;
    if (!(e.anthology || (e.mainNo != null && !isMainNumber(e.mainNo)))) continue;
    placed.add(e);
    if (e.readers < MIN_READERS && !isShown(e)) hide(e, "few readers");
    else storyCandidates.push(e);
  }
  const stories: Entry[] = [];
  for (const e of byReaders(storyCandidates)) {
    if (!isShown(e) && isDuplicate(e)) hide(e, "duplicate");
    else {
      stories.push(e);
      kept.push(titleKey(e.title));
    }
  }
  const sharesNumber = (a: Entry, b: Entry) => a !== b && a.mainNo != null && a.mainNo === b.mainNo;
  const storyRows: Row[] = [];
  for (const e of stories) {
    if (!isShown(e) && e.anthology && stories.some((s) => !s.anthology && sharesNumber(e, s))) {
      tagged.push(toMember(e, null));
      continue;
    }
    const tags: string[] = [];
    if (e.anthology) tags.push("anthology");
    else {
      if (e.compilation) tags.push("collection");
      for (const a of stories) if (a.anthology && sharesNumber(e, a)) tags.push(`in the anthology ${a.title}`);
    }
    storyRows.push({ entry: e, groupPosition: e.mainNo, tags });
  }

  // Rule 6: everything left; the most-read of equal titles stays.
  const left = live.filter((e) => {
    if (placed.has(e)) return false;
    if (isShown(e)) return true;
    if (e.readers < MIN_READERS) hide(e, "few readers");
    else if (e.compilation && (mode === "issues" || mainSub != null)) hide(e, "other edition");
    else return true;
    return false;
  });
  const survivors: Entry[] = [];
  for (const e of byReaders(left)) {
    if (!isShown(e) && isDuplicate(e)) hide(e, "duplicate");
    else {
      survivors.push(e);
      kept.push(titleKey(e.title));
    }
  }

  // Rules 7 and 8: spinoffs (another series shared by 2+ survivors), else other.
  const sharedBy = new Map<string, number>();
  for (const e of survivors) {
    for (const m of e.raw.book.memberships) if (m.seriesId !== mainSub) sharedBy.set(m.seriesId, (sharedBy.get(m.seriesId) ?? 0) + 1);
  }
  const spinoffs = new Map<string, { name: string; rows: Row[] }>();
  const otherRows: Row[] = [...shownLosers];
  for (const e of survivors) {
    const candidates = e.raw.book.memberships
      .filter((m) => m.seriesId !== mainSub && (sharedBy.get(m.seriesId) ?? 0) >= 2)
      .sort((a, b) => sharedBy.get(b.seriesId)! - sharedBy.get(a.seriesId)!);
    const [home, ...rest] = candidates;
    if (!home) {
      otherRows.push({ entry: e, groupPosition: null, tags: e.compilation ? ["collection"] : [] });
      continue;
    }
    const spinoff = spinoffs.get(home.seriesId) ?? { name: home.name, rows: [] };
    spinoff.rows.push({ entry: e, groupPosition: home.position, tags: rest.map((m) => `${m.name} #${m.position ?? "-"}`) });
    spinoffs.set(home.seriesId, spinoff);
  }

  const group = (kind: GroupKind, name: string | null, rows: Row[]): SeriesGroup => ({
    kind, name,
    members: rows.map((r) => ({
      ...toMember(r.entry, kind === "main" ? r.groupPosition : null),
      group: kind, groupName: name, groupPosition: r.groupPosition, tags: [...new Set(r.tags)],
      compilation: r.entry.compilation, anthology: r.entry.anthology,
      ...(isShown(r.entry) ? { shown: true } : {}),
    })).sort(byGroupPosition),
  });
  const groups = [
    group("main", null, mainRows),
    ...[...spinoffs.values()]
      .sort((a, b) => b.rows.length - a.rows.length || a.name.localeCompare(b.name))
      .map((s) => group("spinoff", s.name, s.rows)),
    group("stories", null, storyRows),
    group("other", null, otherRows),
  ].filter((g) => g.members.length > 0);

  return { groups, hidden, tagged };
}

/**
 * A member's number on the series' own number line: its main-series position, else a story's
 * in-between number (a spinoff's number is on the spinoff's line, so it has none). Takes a plain
 * SeriesMember because sources type their members so, though they carry the group fields.
 */
export function numberLinePosition(m: SeriesMember & Partial<Pick<GroupedMember, "group" | "groupPosition">>): number | null {
  return m.position ?? (m.group === "stories" ? m.groupPosition ?? null : null);
}

export function visibleMembers(g: SeriesGrouping): GroupedMember[] {
  return g.groups.flatMap((x) => x.members);
}

/** Sources type their members as SeriesMember, but a grouped comparison's carry the group fields. */
export function isGrouped(m: SeriesMember): m is GroupedMember {
  return "group" in m && "tags" in m;
}
