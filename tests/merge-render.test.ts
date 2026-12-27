import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { expect, test } from "vitest";
import { LibraryMaintenance } from "../app/components/LibraryMaintenance";
import { SeriesBooks } from "../app/components/SeriesBooks";
import { createTestDb } from "../app/db/client.server";
import { externalId } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { mergePreview, workSnapshot } from "../app/lib/work-maintenance.server";

const html = (Component: () => React.ReactNode) =>
  renderToStaticMarkup(createElement(createRoutesStub([{ path: "/", Component }]), {}));

function pair() {
  const db = createTestDb();
  const add = (n: number) => ingestCandidate(db, {
    provider: "openlibrary", externalId: `/works/OL${n}W`, title: `Harbor Lights: Volume ${n}`, authors: ["Ada Quill"], isbns: [`97800000000${n === 1 ? 35 : 42}`],
  }).workId;
  const [a, b] = [add(1), add(2)];
  db.insert(externalId).values({ entityType: "work", entityId: b, provider: "hardcover", value: "77" }).run();
  upsertLibraryEntry(db, b, { status: "in_progress" });
  return { db, a, b };
}
type Props = Parameters<typeof LibraryMaintenance>[0];
const maintenance = (props: Partial<Props>, { db, a } = pair()) => html(() => createElement(LibraryMaintenance, {
  snapshot: workSnapshot(db, a)!, open: "merge", mergeQ: "", mergeResults: [], mergeTotal: 0, preview: null, ...props,
}));

test("the preview marks what differs in the titles, and what the kept book gains", () => {
  const p = pair();
  const out = maintenance({ preview: mergePreview(p.db, p.a, p.b) }, p);
  expect(out).toMatch(/Volume <mark[^>]*>1<\/mark>/);
  expect(out).toMatch(/Volume <mark[^>]*>2<\/mark>/);
  const result = out.slice(out.indexOf('aria-label="Combined result"'));
  expect(result).toMatch(/9780000000042<\/span> \(from the other book\)/);
  expect(result).toMatch(/Hardcover #77<\/span> \(from the other book\)/);
  expect(result).not.toMatch(/9780000000035<\/span> \(from/);
  expect(result).toContain("9780000000035");
});

test("when the other book is kept, what it gains is said to come from this one", () => {
  const p = pair();
  const out = maintenance({ snapshot: workSnapshot(p.db, p.b)!, preview: mergePreview(p.db, p.b, p.a) }, p);
  expect(out).toMatch(/9780000000042<\/span> \(from this book\)/);
  expect(out).not.toContain("(from the other book)");
});

test("search results use words for a status, mark differences and say when there are more", () => {
  const row = { workId: 9, title: "Harbor Lights: Volume 7", mediaType: "book", authors: ["Ada Quill"], status: "in_progress" };
  const out = maintenance({ mergeQ: "harbor", mergeResults: [row, { ...row, workId: 10, status: null }], mergeTotal: 57 });
  expect(out).toContain("In progress");
  expect(out).not.toContain("in_progress");
  expect(out).toContain("not in library");
  expect(out).toMatch(/Volume <mark[^>]*>7<\/mark>/);
  expect(out).toContain("Showing 2 of 57");
  expect(maintenance({ mergeQ: "harbor", mergeResults: [row], mergeTotal: 1 })).not.toContain("Showing");
});

test("a series row shows a book's status in words", () => {
  const work = { id: 1, title: "Fog", mediaType: "book", status: "in_progress", position: 1 };
  const page = { works: [work], watching: false, compare: null, follow: null, addAuthor: "", mergeQ: "", addableWorks: [] };
  const out = html(() => createElement(SeriesBooks, { page: page as never }));
  expect(out).toMatch(/<span[^>]*rounded-full[^>]*>in progress<\/span>/);
});
