import { Form, Link } from "react-router";
import { isWatching, mediaTypeLabel } from "../lib/media";
import { statusWord } from "../lib/status-label";
import { SERIES_KINDS, type SeriesKind } from "../lib/series-kinds";
import { groupLabel, shownGroups, type GroupedComparison } from "../lib/series-standing";
import { GAP } from "../lib/ui";
import { useSelection } from "../lib/use-selection";
import type { SeriesPageData } from "../routes/_app.series_.$id";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { CoverThumb } from "./CoverThumb";
import { EditSection } from "./EditSection";
import { Input } from "./Input";
import { SeriesComparison } from "./SeriesComparison";
import { KindForm } from "./SeriesRowForms";

type BooksPage = Pick<SeriesPageData, "works" | "watching" | "compare" | "merges" | "follow" | "addAuthor" | "mergeQ" | "addableWorks">;

function ComparisonSummary({ compare }: { compare: GroupedComparison }) {
  const groups = shownGroups(compare);
  return (
    <div className="mb-3 space-y-1 text-sm">
      {groups.length ? (
        <p>Progress: {groups.map((g) => `${groupLabel(g)} ${g.read}/${g.total}`).join(" · ")}</p>
      ) : null}
    </div>
  );
}

type KindedWork = { kind: SeriesKind | null };

/**
 * An unmatched series' books in kind groups (Main series first). A series with no non-main book
 * has one unlabelled group, so a plain series renders as it always has.
 */
function kindGroups<T extends KindedWork>(works: T[]): { kind: SeriesKind; heading: string | null; works: T[] }[] {
  const grouped = works.some((w) => w.kind !== null && w.kind !== "main");
  const out = SERIES_KINDS.map((kind) => ({
    kind,
    heading: grouped ? groupLabel({ kind, name: null }) : null,
    works: works.filter((w) => (w.kind ?? "main") === kind),
  }));
  return grouped ? out.filter((g) => g.works.length) : [{ ...out[0], works }];
}

function AddBooks({ page: p }: { page: BooksPage }) {
  const picked = useSelection(p.addableWorks.map((w) => w.id));
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{p.watching ? "Add a film or season to this series" : "Add a book to this series"}</h3>
      <Form method="get" preventScrollReset className="mb-3 flex flex-wrap items-center gap-2">
        {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
        <Input
          name="addAuthor" defaultValue={p.addAuthor} placeholder="Search your library by author or title"
          className="min-w-56 flex-1" aria-label="Search works by author or title"
        />
        <Button type="submit" variant="secondary">Find books</Button>
      </Form>
      {p.addableWorks.length ? (
        <Form method="post" preventScrollReset>
          <input type="hidden" name="intent" value="add_works" />
          {p.addAuthor ? <input type="hidden" name="addAuthor" value={p.addAuthor} /> : null}
          {p.mergeQ ? <input type="hidden" name="mergeQ" value={p.mergeQ} /> : null}
          <label className="mb-2 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            <input
              type="checkbox"
              className="h-4 w-4 accent-orange-600"
              ref={(el) => { if (el) el.indeterminate = picked.some; }}
              checked={picked.all}
              onChange={picked.toggleAll}
            />
            Select all
          </label>
          <ul className="space-y-2 text-sm">
            {p.addableWorks.map((w) => (
              <li key={w.id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox" name="workId" value={w.id}
                    className="h-4 w-4 accent-orange-600"
                    checked={picked.selected.has(w.id)}
                    onChange={() => picked.toggle(w.id)}
                    aria-label={`Select ${w.title}`}
                  />
                  <span>
                    {w.title}{w.authorName ? ` — ${w.authorName}` : ""}
                    {w.firstPublicationYear ? ` (${w.firstPublicationYear})` : ""}
                    {w.mediaType !== "book" ? <span className="text-gray-500 dark:text-gray-400"> · {mediaTypeLabel(w.mediaType)}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Button type="submit" variant="secondary" size="sm" className="mt-3">
            {picked.count ? `Add ${picked.count} selected` : "Add selected"}
          </Button>
        </Form>
      ) : (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {p.addAuthor
            ? `Nothing matching "${p.addAuthor}" that isn't already in this series.`
            : "Search by author or title to find books in your library to add."}
        </p>
      )}
    </div>
  );
}

/** "Books", or what a series you watch holds. */
const headingFor = (p: BooksPage) => (!p.watching ? "Books" : p.works.every((w) => w.mediaType === "tv") ? "Seasons" : p.works.every((w) => w.mediaType === "movie") ? "Films" : "Films and seasons");

/** What a row says beside its title. A season listed with its show and not started is not missing from anything. */
function RowStatus({ w }: { w: BooksPage["works"][number] }) {
  if (!isWatching(w.mediaType)) return w.status ? <Badge tone={w.status}>{statusWord(w.status, w.mediaType)}</Badge> : <span className="text-gray-500 dark:text-gray-400">not in library</span>;
  const facts = [w.unpublished ? "not out yet" : null, w.year, w.episodeCount ? `${w.episodeCount} episodes` : null].filter(Boolean).join(" · ");
  return (
    <>
      {w.status ? <Badge tone={w.status}>{statusWord(w.status, w.mediaType)}</Badge> : <span className="text-gray-500 dark:text-gray-400">not watched</span>}
      {facts ? <span className="text-gray-500 dark:text-gray-400">{` · ${facts}`}</span> : null}
    </>
  );
}

/** The series' books: compared with Hardcover's list when there is one, else as the library has them. */
export function SeriesBooks({ page: p }: { page: BooksPage }) {
  const heading = headingFor(p);
  return (
    <EditSection
      id="books" heading={heading} defaultOpen={p.addAuthor !== ""}
      summary={p.compare ? (
        <>
          <ComparisonSummary compare={p.compare} />
          <SeriesComparison compare={p.compare} merges={p.merges} followed={p.follow?.status === "active"} />
        </>
      ) : (
        <div className="space-y-3">
          {kindGroups(p.works).map((g) => (
            <div key={g.kind}>
              {g.heading ? <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{g.heading}</h3> : null}
              <ol className="space-y-2">
                {g.works.map((w) => (
                  <li key={w.workId} value={w.position ?? undefined} className="flex items-center gap-3">
                    <CoverThumb coverUrl={w.coverUrl} mediaType={w.mediaType} />
                    <div>
                      <Link to={`/works/${w.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{w.title}</Link>
                      {w.position !== null && w.title !== `Season ${w.position}` ? <span className="text-gray-500 dark:text-gray-400">{` #${w.position}`}</span> : null}
                      {" — "}
                      <RowStatus w={w} />
                      {w.position === null && (w.kind === null || w.kind === "main") ? <>{" "}<span className={GAP}>#? set position</span></> : null}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    >
      {p.compare ? null : (
        <>
          <div className="space-y-3">
            {kindGroups(p.works).map((g) => (
              <div key={g.kind}>
                {g.heading ? <h3 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{g.heading}</h3> : null}
                <ul className="space-y-2">
                  {g.works.map((w) => (
                    <li key={w.workId} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{w.title}</span>
                      <div className="flex items-center gap-2">
                        <Form method="post" preventScrollReset className="flex items-center gap-1">
                          <input type="hidden" name="intent" value="set_position" />
                          <input type="hidden" name="workId" value={w.workId} />
                          <Input
                            name="position" type="number" step="any" defaultValue={w.position ?? ""}
                            placeholder="#" className="w-16" aria-label={`Position of ${w.title}`}
                          />
                          <Button type="submit" variant="secondary" size="sm">Set</Button>
                        </Form>
                        <KindForm work={w} />
                        <Form method="post" preventScrollReset>
                          <input type="hidden" name="intent" value="remove_work" />
                          <input type="hidden" name="workId" value={w.workId} />
                          <Button type="submit" variant="secondary" size="sm">Remove</Button>
                        </Form>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Position sets reading order (decimals like 1.5 are fine, to slot a book between two others). Books without a
            position fall back to sorting by first-publication year, then title.
          </p>
        </>
      )}
      <AddBooks page={p} />
    </EditSection>
  );
}
