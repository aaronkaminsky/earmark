import type { ReactNode } from "react";
import { Form, Link } from "react-router";
import type { CompareRow, LibraryWork } from "../lib/series-compare";
import type { MergePreview } from "../lib/merge-entries";
import type { GroupedMember } from "../lib/series-groups";
import type { Problem } from "../lib/series-problems";
import type { GroupedComparison } from "../lib/series-standing";
import { statusLabel } from "../lib/status-label";
import type { SeriesMember } from "../providers/types";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { MergePreviewPanel } from "./LibraryMaintenance";
import { Select } from "./Select";


const VIA_LABEL = { isbn: "ISBN", title: "title", position: "number" } as const;

const memberNumber = (m: SeriesMember): number | null =>
  m.position ?? ("groupPosition" in m ? (m as GroupedMember).groupPosition : null) ?? null;

const highlight = "font-semibold text-amber-700 dark:text-amber-400";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-20 shrink-0 text-gray-500 dark:text-gray-400">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Column({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section aria-label={heading} className="space-y-1">
      <h4 className="text-xs font-semibold text-gray-900 dark:text-gray-100">{heading}</h4>
      <dl className="space-y-0.5">{children}</dl>
    </section>
  );
}

function pairedBy(work: LibraryWork, member: SeriesMember, via: "isbn" | "title" | "position" | null): string {
  if (work.linkedBookId === member.externalId) return "your link";
  if (via) return `${VIA_LABEL[via]} (a guess)`;
  return work.isbnBookId === member.externalId ? "ISBN (a guess)" : "title or number (a guess)";
}

function HardcoverColumn({ member, differs }: { member: SeriesMember; differs: boolean }) {
  const number = memberNumber(member);
  return (
    <Column heading="Hardcover">
      <Field label="Title">{member.title}</Field>
      <Field label="Number"><span className={differs ? highlight : undefined}>{number ?? "—"}</span></Field>
      <Field label="Released">{member.releaseYear ?? "—"}</Field>
    </Column>
  );
}

function LibraryColumn({ heading, work, member, via, differs }: {
  heading: string; work: LibraryWork; member: SeriesMember | null; via: "isbn" | "title" | "position" | null; differs: boolean;
}) {
  return (
    <Column heading={heading}>
      <Field label="Title">
        <Link to={`/works/${work.workId}`} className="font-medium hover:text-orange-600 dark:hover:text-orange-400">{work.title}</Link>
      </Field>
      <Field label="Number"><span className={differs ? highlight : undefined}>{work.position ?? "—"}</span></Field>
      {work.status ? <Field label="Status"><Badge tone={work.status}>{statusLabel(work.status)}</Badge></Field> : null}
      <Field label="ISBN">{work.isbn ?? "—"}</Field>
      {member ? <Field label="Paired by">{pairedBy(work, member, via)}</Field> : null}
      {(work.alsoIn ?? []).map((s) => (
        <Field key={s.seriesId} label="Also in">{s.name}{s.position != null ? ` #${s.position}` : ""}</Field>
      ))}
    </Column>
  );
}

export function IdForms({ work, bookId, intent, label, variant = "secondary" }: {
  work: LibraryWork; bookId?: string; intent: string; label: string; variant?: "primary" | "secondary";
}) {
  return (
    <Form method="post" preventScrollReset>
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="workId" value={work.workId} />
      {bookId ? <input type="hidden" name="bookId" value={bookId} /> : null}
      <Button type="submit" variant={variant} size="sm">{label}</Button>
    </Form>
  );
}

export function PairWith({ work, pairable }: { work: LibraryWork; pairable: SeriesMember[] }) {
  if (!pairable.length) return null;
  return (
    <Form method="post" preventScrollReset className="flex items-center gap-1">
      <input type="hidden" name="intent" value="compare_pair" />
      <input type="hidden" name="workId" value={work.workId} />
      <Select name="bookId" aria-label={`Hardcover book that ${work.title} is`}>
        {pairable.map((m) => (
          <option key={m.externalId} value={m.externalId}>{memberNumber(m) ?? "—"} · {m.title}</option>
        ))}
      </Select>
      <Button type="submit" variant="secondary" size="sm" aria-label={`Pair ${work.title}`}>Pair</Button>
    </Form>
  );
}

function linkedElsewhere(work: LibraryWork, member: SeriesMember, compare: GroupedComparison): string | null {
  if (!work.linkedBookId || work.linkedBookId === member.externalId) return null;
  const other = compare.groups.flatMap((g) => g.rows).find((r) => r.member.externalId === work.linkedBookId);
  return other ? other.member.title : null;
}

function sentence(problem: Problem, row: CompareRow | undefined, compare: GroupedComparison): string {
  switch (problem.kind) {
    case "numbers":
      return `You have this at #${problem.yours ?? "—"}; Hardcover numbers it #${problem.theirs}.`;
    case "guessed": {
      const elsewhere = row && row.kind === "assumed" ? linkedElsewhere(row.work, row.member, compare) : null;
      return `Paired by ${VIA_LABEL[problem.via]} only, not confirmed.${elsewhere ? ` Your book is linked to a different Hardcover record (${elsewhere}).` : ""}`;
    }
    case "duplicate":
      return "Two books in your library both match this entry. Usually one is a duplicate.";
    case "unlisted":
      return problem.inList
        ? "Hardcover lists this book in the series, but not as a numbered entry."
        : "This book is in your series but not in Hardcover's list for it.";
  }
}

const letter = (i: number) => String.fromCharCode(65 + i);

/** A merge of each copy with the first, two at a time, as the preview takes. */
function MergeCopies({ works, merges }: { works: LibraryWork[]; merges: MergePreview[] }) {
  return works.slice(1).map((w, i) => {
    const preview = merges.find((m) => m.current.id === works[0].workId && m.other.id === w.workId);
    if (!preview) return null;
    const other = letter(i + 1);
    return (
      <details key={w.workId}>
        <summary className="cursor-pointer font-medium">{`Merge A and ${other}…`}</summary>
        <MergePreviewPanel
          preview={preview} intent="merge_copies"
          names={{ current: { heading: "Book A", phrase: "book A" }, other: { heading: `Book ${other}`, phrase: `book ${other}` } }}
        />
      </details>
    );
  });
}

/** What is wrong with a row or an unpaired book, both sides of it, and the fixes. Rendered under the row. */
export function ProblemPanel({ problem, row, work, compare, pairable, merges = [] }: {
  problem: Problem; row?: CompareRow; work?: LibraryWork; compare: GroupedComparison; pairable: SeriesMember[]; merges?: MergePreview[];
}) {
  const differs = problem.kind === "numbers";
  let columns: ReactNode = null;
  let fixes: ReactNode = null;
  if (row?.kind === "duplicate") {
    columns = row.works.map((w, i) => (
      <div key={w.workId} className="space-y-2">
        <LibraryColumn heading={`Your book ${letter(i)}`} work={w} member={row.member} via={null} differs={false} />
        <div className="flex flex-wrap items-center gap-2">
          <IdForms work={w} bookId={row.member.externalId} intent="compare_reject" label="Not this book" />
          <PairWith work={w} pairable={pairable} />
        </div>
      </div>
    ));
    fixes = <MergeCopies works={row.works} merges={merges} />;
  } else if (row && (row.kind === "owned" || row.kind === "assumed")) {
    const w = row.work;
    columns = (
      <>
        <HardcoverColumn member={row.member} differs={differs} />
        <LibraryColumn heading="Your library" work={w} member={row.member} via={row.kind === "assumed" ? row.via : null} differs={differs} />
      </>
    );
    fixes = (
      <div className="flex flex-wrap items-center gap-2">
        {problem.kind === "numbers" ? (
          <>
            <IdForms work={w} intent="compare_position" label={`Use #${problem.theirs}`} variant="primary" />
            {problem.yours != null ? <IdForms work={w} intent="compare_keep_position" label={`Keep #${problem.yours}`} /> : null}
          </>
        ) : null}
        {problem.kind === "guessed" ? (
          <IdForms work={w} bookId={row.member.externalId} intent="compare_link" label="Yes, same book" variant="primary" />
        ) : null}
        <IdForms work={w} bookId={row.member.externalId} intent="compare_reject" label="Not this book" />
        <PairWith work={w} pairable={pairable} />
      </div>
    );
  } else if (work) {
    columns = <LibraryColumn heading="Your library" work={work} member={null} via={null} differs={false} />;
    fixes = (
      <div className="flex flex-wrap items-center gap-2">
        <PairWith work={work} pairable={pairable} />
        <IdForms work={work} intent="compare_unlisted_ok" label="It's fine, keep it" variant="primary" />
        <IdForms work={work} intent="remove_work" label="Remove from this series" />
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/40 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/20">
      <p>{sentence(problem, row, compare)}</p>
      <div className="grid gap-3 sm:grid-cols-2">{columns}</div>
      {fixes}
    </div>
  );
}
