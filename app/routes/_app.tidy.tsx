import { eq } from "drizzle-orm";
import type { ReactNode } from "react";
import { Form, Link, redirect, useLoaderData } from "react-router";
import type { Route } from "./+types/_app.tidy";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Select } from "../components/Select";
import { SettledLine } from "../components/SettledLine";
import { TitleDiff } from "../components/TitleDiff";
import { PageHeader } from "../components/PageHeader";
import { ReleaseCheckControl } from "../components/ReleaseCheck";
import { ReleasesInbox } from "../components/ReleasesInbox";
import { GraphicNovelQuestions } from "../components/GraphicNovelQuestions";
import { WaitingScans } from "../components/WaitingScans";
import { getDb, type Db } from "../db/client.server";
import { series, work } from "../db/schema";
import { requireAuth } from "../lib/auth.server";
import { viewOf } from "../lib/side.server";
import { dismissDuplicate } from "../lib/catalog.server";
import { handleCleanupAction } from "../lib/cleanup-actions.server";
import { handleReleaseAction } from "../lib/release-actions.server";
import { isSeriesKind, KIND_LABEL, SERIES_KINDS } from "../lib/series-kinds";
import { setSeriesKind } from "../lib/series.server";
import { followLabel, ignoredLabel, kindLabel, mergedLabel, notDuplicateLabel, seenLabel, suggestionLabel } from "../lib/settled";
import { useSettled } from "../lib/use-settled";
import { recordUndo } from "../lib/undo.server";
import { isReading, mediaTypeLabel } from "../lib/media";
import { makeGraphicNovels, settleBooks, undoSorting } from "../lib/graphic-novels.server";
import { formatReleaseDate } from "../lib/release-date";
import { isReleasePlotsRunning, maybeStartReleasePlots } from "../lib/release-plots.server";
import { inboxGroups, recentlySettled, releaseCheckState } from "../lib/releases.server";
import { GAP_KINDS, type GapKind, ignoreGap, ignoreMissingNumbers, ignoreSameNumber, markPublishedSeen, tidyLists } from "../lib/tidy.server";
import { getProviders, getSeriesSource } from "../providers/index.server";
import { pageTitle } from "../lib/page-title";

export const meta = () => pageTitle("Tidy up");

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  const db = getDb();
  maybeStartReleasePlots(db, { providers: getProviders(db), seriesSource: getSeriesSource(db) });
  const view = await viewOf(db, request);
  return {
    ...tidyLists(db, view),
    releases: {
      groups: inboxGroups(db, { showAll: false }).groups.filter((g) => view.has(g.targetType, g.targetId)), looking: isReleasePlotsRunning(), books: recentlySettled(db),
    },
    checkState: releaseCheckState(db),
  };
}

function positiveInt(value: FormDataEntryValue | null): number | null {
  const n = Number(value);
  return typeof value === "string" && value.trim() !== "" && Number.isInteger(n) && n > 0 ? n : null;
}

const titleOf = (db: Db, workId: number) => db.select({ title: work.title }).from(work).where(eq(work.id, workId)).get()?.title ?? "";
const nameOf = (db: Db, seriesId: number) => db.select({ name: series.name }).from(series).where(eq(series.id, seriesId)).get()?.name ?? "";

export async function action({ request }: Route.ActionArgs) {
  await requireAuth(request);
  const db = getDb();
  const form = await request.formData();

  if (form.get("intent") === "ignore_gap") {
    const kind = String(form.get("kind"));
    const workId = positiveInt(form.get("workId"));
    const seriesId = positiveInt(form.get("seriesId"));
    if (!(GAP_KINDS as readonly string[]).includes(kind)) throw new Response("bad kind", { status: 400 });
    if (workId === null) throw new Response("bad work", { status: 400 });
    if (kind === "series_position" && seriesId === null) throw new Response("bad series", { status: 400 });
    const label = kind === "series_position" ? ignoredLabel.series_position(titleOf(db, workId), nameOf(db, seriesId!)) : ignoredLabel[kind as "no_year" | "no_creators"](titleOf(db, workId));
    recordUndo(db, { label, path: "/tidy" }, () => ignoreGap(db, kind as GapKind, workId, kind === "series_position" ? seriesId! : undefined));
    return redirect("/tidy");
  }

  if (form.get("intent") === "ignore_same_number") {
    const seriesId = positiveInt(form.get("seriesId"));
    const position = Number(form.get("position"));
    if (seriesId === null) throw new Response("bad series", { status: 400 });
    if (!Number.isFinite(position) || String(form.get("position") ?? "").trim() === "") throw new Response("bad position", { status: 400 });
    recordUndo(db, { label: ignoredLabel.same_number(nameOf(db, seriesId), position), path: "/tidy" }, () => ignoreSameNumber(db, seriesId, position));
    return redirect("/tidy");
  }

  if (form.get("intent") === "ignore_missing_number") {
    const seriesId = positiveInt(form.get("seriesId"));
    if (seriesId === null) throw new Response("bad series", { status: 400 });
    recordUndo(db, { label: ignoredLabel.missing_number(nameOf(db, seriesId)), path: "/tidy" }, () => ignoreMissingNumbers(db, seriesId));
    return redirect("/tidy");
  }

  if (form.get("intent") === "published_seen") {
    const workId = positiveInt(form.get("workId"));
    if (workId === null) throw new Response("bad work", { status: 400 });
    recordUndo(db, { label: seenLabel(titleOf(db, workId)), path: "/tidy" }, () => markPublishedSeen(db, workId));
    return redirect("/tidy");
  }

  if (form.get("intent") === "sort_books" || form.get("intent") === "undo_sort") {
    const as = form.get("as");
    const ids = String(form.get("ids") ?? "").split(",").map((p) => positiveInt(p));
    if (as !== "graphic_novel" && as !== "book") throw new Response("bad type", { status: 400 });
    if (ids.some((id) => id === null)) throw new Response("bad work", { status: 400 });
    if (form.get("intent") === "undo_sort") {
      undoSorting(db, as, ids as number[]);
      return { ok: true };
    }
    return { sorted: as, ids: (as === "graphic_novel" ? makeGraphicNovels : settleBooks)(db, ids as number[]) };
  }

  if (form.get("intent") === "not_duplicate") {
    const workId = positiveInt(form.get("workId"));
    const parts = String(form.get("otherIds") ?? "").split(",").map((p) => positiveInt(p));
    if (workId === null) throw new Response("bad work", { status: 400 });
    if (parts.length === 0 || parts.some((p) => p === null)) throw new Response("bad others", { status: 400 });
    recordUndo(db, { label: notDuplicateLabel(titleOf(db, workId)), path: "/tidy" }, () => dismissDuplicate(db, workId, parts as number[]));
    return redirect("/tidy");
  }

  if (form.get("intent") === "set_series_kind") {
    const workId = positiveInt(form.get("workId"));
    const seriesId = positiveInt(form.get("seriesId"));
    const kind = String(form.get("kind"));
    if (workId === null) throw new Response("bad work", { status: 400 });
    if (seriesId === null) throw new Response("bad series", { status: 400 });
    if (!isSeriesKind(kind)) throw new Response("bad kind", { status: 400 });
    recordUndo(db, { label: kindLabel(titleOf(db, workId), nameOf(db, seriesId), kind), path: "/tidy" }, () => setSeriesKind(db, seriesId, workId, kind));
    return redirect("/tidy");
  }

  const response = handleReleaseAction(db, form, "/tidy") ?? handleCleanupAction(db, form, "/tidy");
  if (!response) throw new Response("bad intent", { status: 400 });
  return response;
}

const LINK = "hover:text-orange-600 dark:hover:text-orange-400";

function Section({ title, count, empty = count === 0, aside, after, children }: {
  title: string; count: number; /** Nothing to show, not even a line for what was just cleared. */ empty?: boolean; aside?: ReactNode; after?: ReactNode; children: ReactNode;
}) {
  return (
    <details open className="mb-4 rounded-xl bg-white p-4 shadow-card dark:bg-gray-900 dark:shadow-card-dark">
      <summary className="flex cursor-pointer flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
          {title} <Badge tone={count > 0 ? "accent" : "neutral"}>{count}</Badge>
        </h2>
      </summary>
      <div className="mt-3">
        {aside}
        {empty ? <Nothing /> : children}
        {after}
      </div>
    </details>
  );
}

function Nothing() {
  return <p className="text-sm text-gray-500 dark:text-gray-400">Nothing here.</p>;
}

function IgnoreForm({ kind, workId, seriesId, onSubmit }: { kind: GapKind; workId: number; seriesId?: number; onSubmit: () => void }) {
  return (
    <Form method="post" preventScrollReset onSubmit={onSubmit}>
      <input type="hidden" name="intent" value="ignore_gap" />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="workId" value={workId} />
      {seriesId !== undefined ? <input type="hidden" name="seriesId" value={seriesId} /> : null}
      <Button type="submit" variant="secondary" size="sm">Ignore</Button>
    </Form>
  );
}

function GapList({ title, count, empty = count === 0, tone = "accent", children }: { title: string; count: number; empty?: boolean; tone?: "accent" | "neutral"; children: ReactNode }) {
  return (
    <details className="rounded-lg border border-gray-100 px-3 py-2 dark:border-gray-800">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium text-gray-800 dark:text-gray-200">
        {title} <Badge tone={count > 0 ? tone : "neutral"}>{count}</Badge>
      </summary>
      <div className="mt-2">{empty ? <Nothing /> : children}</div>
    </details>
  );
}

export default function Tidy() {
  const { duplicates, releases, checkState, suggestions, gaps, waiting, comics } = useLoaderData<typeof loader>();
  const releaseCount = releases.groups.reduce((n, g) => n + g.rows.length, 0);
  const gapCount = gaps.seriesPosition.length + gaps.noCreators.length + gaps.noYear.length + gaps.newlyPublished.length
    + gaps.sameNumber.length + gaps.missingNumber.length;
  const dups = useSettled(duplicates, (g) => g.key);
  const follows = useSettled(suggestions, (x) => String(x.seriesId));
  const loose = useSettled(gaps.seriesPosition, (g) => `${g.seriesId}-${g.workId}`);
  const clashes = useSettled(gaps.sameNumber, (g) => `${g.seriesId}-${g.position}-${g.books[0].workId}`);
  const missing = useSettled(gaps.missingNumber, (g) => String(g.seriesId));
  const nobody = useSettled(gaps.noCreators, (g) => String(g.workId));
  const out = useSettled(gaps.newlyPublished, (g) => String(g.workId));
  const yearless = useSettled(gaps.noYear, (g) => String(g.workId));
  const noGaps = [loose, clashes, missing, nobody, out, yearless].every((l) => l.items.length === 0);
  return (
    <div>
      <PageHeader title="Tidy up" />

      <Section title="Scans waiting for review" count={waiting.length}>
        <WaitingScans scans={waiting} />
      </Section>

      <Section title="Are these graphic novels?" count={comics.length} after={<GraphicNovelQuestions questions={comics} />}>
        {null}
      </Section>

      <Section title="Possible duplicates" count={duplicates.length} empty={!dups.items.length}>
        <ul className="space-y-3 text-sm">
          {dups.items.map((i) => {
            if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} className="py-0" />;
            const g = i.row;
            const others = (id: number) => g.works.filter((o) => o.id !== id);
            return <li key={g.key} className="space-y-1.5">
              {g.works.map((w) => (
                <div key={w.id} className="flex items-center justify-between gap-2">
                  <Link to={`/works/${w.id}`} className={LINK}><TitleDiff title={w.title} others={others(w.id).map((o) => o.title)} /></Link>
                  <div className="flex gap-1.5">
                    <Form method="post" preventScrollReset onSubmit={() => dups.settle([g], notDuplicateLabel(w.title))}>
                      <input type="hidden" name="intent" value="not_duplicate" />
                      <input type="hidden" name="workId" value={w.id} />
                      <input
                        type="hidden" name="otherIds"
                        value={others(w.id).map((o) => o.id).join(",")}
                      />
                      <button
                        type="submit"
                        className="rounded px-1 py-1 text-xs text-gray-600 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-600 dark:text-gray-300 dark:focus-visible:outline-gray-300"
                      >
                        Not a duplicate
                      </button>
                    </Form>
                    <Form method="post" preventScrollReset onSubmit={() => dups.settle([g], mergedLabel(others(w.id).map((o) => o.title), w.title))}>
                      <input type="hidden" name="intent" value="merge_duplicate_work" />
                      <input type="hidden" name="targetId" value={w.id} />
                      <input
                        type="hidden" name="sourceIds"
                        value={others(w.id).map((o) => o.id).join(",")}
                      />
                      <Button type="submit" variant="secondary" size="sm">Keep this one</Button>
                    </Form>
                  </div>
                </div>
              ))}
              {/* The preview takes two books, so a bigger group is compared with its first one at a time. */}
              <div className="flex flex-wrap gap-x-3 text-xs">
                {others(g.works[0].id).map((o) => (
                  <Link
                    key={o.id} to={`/works/${g.works[0].id}?mergeWith=${o.id}#library-maintenance`}
                    aria-label={`Compare ${g.works[0].title} with ${o.title}`}
                    className="py-1 font-medium text-orange-600 hover:underline dark:text-orange-400"
                  >
                    {g.works.length > 2 ? `Compare with ${o.title}` : "Compare"}
                  </Link>
                ))}
              </div>
            </li>;
          })}
        </ul>
      </Section>

      <Section
        title="New releases"
        count={releaseCount}
        empty={false}
        aside={
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <ReleaseCheckControl state={checkState} />
            <Link to="/releases" className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400">Full view</Link>
          </div>
        }
      >
        <ReleasesInbox groups={releases.groups} looking={releases.looking} books={releases.books} empty={<Nothing />} />
      </Section>

      <Section title="Suggested follows" count={suggestions.length} empty={!follows.items.length}>
        <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
          {follows.items.map((i) => {
            if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/series/${i.key}`} />;
            const s = i.row;
            return <li key={s.seriesId} className="flex items-center justify-between gap-2 py-2">
              <div>
                <Link to={`/series/${s.seriesId}`} className={`font-medium ${LINK}`}>{s.name}</Link>
                {" "}<span className="text-gray-500 dark:text-gray-400">({s.readCount} read)</span>
              </div>
              <Form
                method="post" preventScrollReset className="flex gap-1"
                onSubmit={(e) => {
                  const pressed = (e.nativeEvent as SubmitEvent).submitter;
                  const dismissed = pressed instanceof HTMLButtonElement && pressed.value === "dismiss";
                  follows.settle([s], dismissed ? suggestionLabel(s.name) : followLabel(s.name, "active"));
                }}
              >
                <input type="hidden" name="seriesId" value={s.seriesId} />
                <Button name="intent" value="follow" type="submit" variant="secondary" size="sm">Follow</Button>
                <Button name="intent" value="dismiss" type="submit" variant="secondary" size="sm">Dismiss</Button>
              </Form>
            </li>;
          })}
        </ul>
      </Section>

      <Section
        title="Data gaps" count={gapCount} empty={noGaps}
        // Not a gap, so it shows even when there are none: the one place an undated Unpublished book stays findable.
        after={gaps.waiting.length ? (
          <div className="mt-2">
            <GapList title="Waiting to be published" count={gaps.waiting.length} tone="neutral">
              <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
                {gaps.waiting.map((g) => (
                  <li key={g.workId} className="flex flex-wrap items-center gap-2 py-2">
                    <Link to={`/works/${g.workId}?edit=1#field-published`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {g.releaseDate || g.year != null ? (
                      <span className="text-gray-500 dark:text-gray-400">expected {g.releaseDate ? formatReleaseDate(g.releaseDate) : g.year}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </GapList>
          </div>
        ) : null}
      >
        <div className="space-y-2">
          <GapList title="Series links with no position" count={gaps.seriesPosition.length} empty={!loose.items.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {loose.items.map((i) => {
                if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/works/${i.settled.rows[0].workId}`} />;
                const g = i.row;
                return <li key={`${g.seriesId}-${g.workId}`} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <Link to={`/works/${g.workId}?edit=1#field-series-${g.seriesId}`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {" in "}
                    <Link to={`/series/${g.seriesId}`} className={LINK}>{g.seriesName}</Link>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Form
                      method="post" preventScrollReset className="flex items-center gap-1"
                      onSubmit={(e) => {
                        const kind = String(new FormData(e.currentTarget).get("kind"));
                        // A main book still needs its number, so it stays listed.
                        if (isSeriesKind(kind) && kind !== "main") loose.settle([g], kindLabel(g.title, g.seriesName, kind));
                      }}
                    >
                      <input type="hidden" name="intent" value="set_series_kind" />
                      <input type="hidden" name="seriesId" value={g.seriesId} />
                      <input type="hidden" name="workId" value={g.workId} />
                      <Select name="kind" defaultValue="main" aria-label={`Kind of ${g.title} in ${g.seriesName}`}>
                        {SERIES_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                      </Select>
                      <Button type="submit" variant="secondary" size="sm">Set</Button>
                    </Form>
                    <IgnoreForm kind="series_position" workId={g.workId} seriesId={g.seriesId} onSubmit={() => loose.settle([g], ignoredLabel.series_position(g.title, g.seriesName))} />
                  </div>
                </li>;
              })}
            </ul>
          </GapList>
          <GapList title="Same number twice" count={gaps.sameNumber.length} empty={!clashes.items.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {clashes.items.map((i) => {
                if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/series/${i.settled.rows[0].seriesId}`} />;
                const g = i.row;
                return <li key={`${g.seriesId}-${g.position}-${g.books[0].workId}`} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <Link to={`/series/${g.seriesId}`} className={`font-medium ${LINK}`}>{g.seriesName} #{g.position}</Link>
                    {": "}
                    {g.books.map((b, i) => (
                      <span key={b.workId}>
                        {i > 0 ? " · " : null}
                        <Link to={`/works/${b.workId}?edit=1#field-series-${g.seriesId}`} className={LINK}>{b.title}</Link>
                      </span>
                    ))}
                  </span>
                  <Form method="post" preventScrollReset onSubmit={() => clashes.settle([g], ignoredLabel.same_number(g.seriesName, g.position))}>
                    <input type="hidden" name="intent" value="ignore_same_number" />
                    <input type="hidden" name="seriesId" value={g.seriesId} />
                    <input type="hidden" name="position" value={g.position} />
                    <Button type="submit" variant="secondary" size="sm">Ignore</Button>
                  </Form>
                </li>;
              })}
            </ul>
          </GapList>
          <GapList title="Missing number" count={gaps.missingNumber.length} empty={!missing.items.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {missing.items.map((i) => {
                if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/series/${i.settled.rows[0].seriesId}`} />;
                const g = i.row;
                return <li key={g.seriesId} className="flex items-center justify-between gap-2 py-2">
                  <span>
                    <Link to={`/series/${g.seriesId}`} className={`font-medium ${LINK}`}>{g.seriesName}</Link>
                    {" missing #"}{g.numbers.join(", ")}
                  </span>
                  <Form method="post" preventScrollReset onSubmit={() => missing.settle([g], ignoredLabel.missing_number(g.seriesName))}>
                    <input type="hidden" name="intent" value="ignore_missing_number" />
                    <input type="hidden" name="seriesId" value={g.seriesId} />
                    <Button type="submit" variant="secondary" size="sm">Ignore</Button>
                  </Form>
                </li>;
              })}
            </ul>
          </GapList>
          <GapList title="Books with no creators" count={gaps.noCreators.length} empty={!nobody.items.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {nobody.items.map((i) => {
                if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/works/${i.settled.rows[0].workId}`} />;
                const g = i.row;
                return <li key={g.workId} className="flex items-center justify-between gap-2 py-2">
                  <Link to={`/works/${g.workId}?edit=1#field-creators`} className={`font-medium ${LINK}`}>{g.title}</Link>
                  <IgnoreForm kind="no_creators" workId={g.workId} onSubmit={() => nobody.settle([g], ignoredLabel.no_creators(g.title))} />
                </li>;
              })}
            </ul>
          </GapList>
          <GapList title="Newly published" count={gaps.newlyPublished.length} empty={!out.items.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {out.items.map((i) => {
                if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/works/${i.settled.rows[0].workId}`} />;
                const g = i.row;
                return <li key={g.workId} className="flex items-center justify-between gap-2 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link to={`/works/${g.workId}?edit=1#field-published`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {g.year != null ? <span className="text-gray-500 dark:text-gray-400">{g.year}</span> : null}
                  </span>
                  <Form method="post" preventScrollReset onSubmit={() => out.settle([g], seenLabel(g.title))}>
                    <input type="hidden" name="intent" value="published_seen" />
                    <input type="hidden" name="workId" value={g.workId} />
                    <Button type="submit" variant="secondary" size="sm" aria-label={`Seen ${g.title}`}>Seen</Button>
                  </Form>
                </li>;
              })}
            </ul>
          </GapList>
          <GapList title="No year" count={gaps.noYear.length} empty={!yearless.items.length}>
            <ul className="divide-y divide-gray-100 text-sm dark:divide-gray-800">
              {yearless.items.map((i) => {
                if (!("row" in i)) return <SettledLine key={i.key} settled={i.settled} to={`/works/${i.settled.rows[0].workId}`} />;
                const g = i.row;
                return <li key={g.workId} className="flex items-center justify-between gap-2 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link to={`/works/${g.workId}?edit=1#field-published`} className={`font-medium ${LINK}`}>{g.title}</Link>
                    {!isReading(g.mediaType) ? (
                      <span className="rounded bg-gray-100 px-1.5 py-px text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-300">{mediaTypeLabel(g.mediaType)}</span>
                    ) : null}
                  </span>
                  <IgnoreForm kind="no_year" workId={g.workId} onSubmit={() => yearless.settle([g], ignoredLabel.no_year(g.title))} />
                </li>;
              })}
            </ul>
          </GapList>
        </div>
      </Section>
    </div>
  );
}
