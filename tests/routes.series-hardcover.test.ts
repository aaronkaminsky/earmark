import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeAll, expect, test } from "vitest";
import { getDb } from "../app/db/client.server";
import { series } from "../app/db/schema";
import { ingestCandidate, upsertLibraryEntry } from "../app/lib/catalog.server";
import { CANON_ISBN, GROUP_ISBN } from "../app/providers/fixture.server";

beforeAll(() => {
  process.env.APP_PASSWORD_HASH = bcrypt.hashSync("pw", 10);
  process.env.SESSION_SECRET = "test-secret";
  process.env.DATABASE_PATH = ":memory:";
  process.env.FIXTURE_PROVIDERS = "1";
});

async function authedRequest(url: string, init?: RequestInit) {
  const { createSessionCookie } = await import("../app/lib/auth.server");
  const cookie = (await createSessionCookie("pw"))!;
  return new Request(url, { ...init, headers: { ...init?.headers, Cookie: cookie } });
}

function seedSeries(name: string, isbn: string): number {
  ingestCandidate(getDb(), { provider: "t", externalId: `${name}-1`, title: `${name} One`, authors: ["A"],
    isbns: [isbn], seriesName: name, seriesPosition: 1 });
  return getDb().select().from(series).all().find((s) => s.name === name)!.id;
}

async function act(id: number, fields: Record<string, string>): Promise<Response> {
  const { action } = await import("../app/routes/_app.series_.$id");
  return (action as any)({
    request: await authedRequest(`http://x/series/${id}`, { method: "POST", body: new URLSearchParams(fields) }),
    params: { id: String(id) },
  });
}

async function load(id: number, query = "") {
  const { loader } = await import("../app/routes/_app.series_.$id");
  return (loader as any)({ request: await authedRequest(`http://x/series/${id}${query}`), params: { id: String(id) } });
}

function setHardcover(id: number, status: "matched" | "manual") {
  getDb().update(series).set({ hardcoverSeriesId: 9001, hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga",
    hardcoverStatus: status }).where(eq(series.id, id)).run();
}

const row = (id: number) => getDb().select().from(series).where(eq(series.id, id)).get()!;

test("the loader exposes a fresh series' Hardcover state, and hides it with no source", async () => {
  const id = seedSeries("Loader Saga", "9780000000202");
  expect((await load(id)).hardcover).toEqual({ status: null, name: null, slug: null });
  const token = process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
  delete process.env.HARDCOVER_API_TOKEN;
  try {
    expect((await load(id)).hardcover).toBeNull();
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
    if (token !== undefined) process.env.HARDCOVER_API_TOKEN = token;
  }
});

test("hardcover_set with a Hardcover URL sets the series manually", async () => {
  const id = seedSeries("Set Saga", "9780000000203");
  const res = await act(id, { intent: "hardcover_set", ref: "https://hardcover.app/series/canon-saga" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "manual", hardcoverName: "Canon Saga", hardcoverSlug: "canon-saga" });
});

test("hardcover_set with a foreign URL reports the error and changes nothing", async () => {
  const id = seedSeries("Bad Ref Saga", "9780000000204");
  const res = await act(id, { intent: "hardcover_set", ref: "https://example.com/x" });
  expect(decodeURIComponent(res.headers.get("Location")!)).toMatch(/hardcoverError=.*URL or id/);
  expect(row(id).hardcoverStatus).toBeNull();
});

test("hardcover_unlink marks the series unlinked", async () => {
  const id = seedSeries("Unlink Saga", "9780000000205");
  setHardcover(id, "matched");
  await act(id, { intent: "hardcover_unlink" });
  expect(row(id)).toMatchObject({ hardcoverStatus: "unlinked", hardcoverName: null, hardcoverSlug: null });
});

test("hardcover_match resolves by ISBN and name", async () => {
  const id = seedSeries("Canon Saga Match", CANON_ISBN);
  const res = await act(id, { intent: "hardcover_match" });
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id)).toMatchObject({ hardcoverStatus: "matched", hardcoverName: "Canon Saga" });
});

test("hardcover_match clears a previous match before resolving", async () => {
  const id = seedSeries("Rematch Saga", "9780000000206");
  setHardcover(id, "manual");
  await act(id, { intent: "hardcover_match" });
  expect(row(id)).toMatchObject({
    hardcoverStatus: "unmatched", hardcoverSeriesId: null, hardcoverName: null, hardcoverSlug: null,
  });
});

test("set_track_mode sets the series' track mode and redirects back", async () => {
  const id = seedSeries("Track Saga", "9780000000208");
  expect(row(id).trackMode).toBe("volumes");
  const res = await act(id, { intent: "set_track_mode", mode: "issues" });
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`/series/${id}`);
  expect(row(id).trackMode).toBe("issues");
});

test("set_track_mode changes only its own series; an unknown series is a 404", async () => {
  const id = seedSeries("Own Track Saga", "9780000000211");
  const other = seedSeries("Bystander Track Saga", "9780000000212");
  await act(id, { intent: "set_track_mode", mode: "issues" });
  expect(row(id).trackMode).toBe("issues");
  expect(row(other).trackMode).toBe("volumes");
  await expect(act(987654, { intent: "set_track_mode", mode: "issues" })).rejects.toMatchObject({ status: 404 });
});

test("set_track_mode with an unknown mode is a 400 and changes nothing", async () => {
  const id = seedSeries("Bogus Track Saga", "9780000000209");
  expect(row(id).trackMode).toBe("volumes");
  await expect(act(id, { intent: "set_track_mode", mode: "bogus" })).rejects.toMatchObject({ status: 400 });
  expect(row(id).trackMode).toBe("volumes");
});

async function renderPage(id: number, query = "", override: Record<string, unknown> = {}): Promise<string> {
  const route = await import("../app/routes/_app.series_.$id");
  const data = { ...(await load(id, query)), ...override };
  const Stub = createRoutesStub([{ id: "series", path: "/series/:id", Component: route.default as any, loader: () => data }]);
  return renderToStaticMarkup(createElement(Stub, {
    initialEntries: [`/series/${id}${query}`], hydrationData: { loaderData: { series: data } },
  }));
}

const CARD_NEXT_UP = '<strong class="font-semibold">Next up:</strong>';

test("with a Hardcover comparison loaded, the card's library-only Next up line gives way to the grouped one", async () => {
  ingestCandidate(getDb(), { provider: "t", externalId: "group-1", title: "Group Dawn", authors: ["Group Testauthor"],
    isbns: [GROUP_ISBN], seriesName: "Group Saga", seriesPosition: 1 });
  const id = getDb().select().from(series).all().find((s) => s.name === "Group Saga")!.id;
  await act(id, { intent: "hardcover_match" });
  await act(id, { intent: "compare_load" });
  const html = await renderPage(id);
  expect(html).toContain("Last read:");
  expect(html).toContain('aria-label="Compared with Hardcover"');
  // React separates the literal text and the title with a comment in static markup.
  expect(html).toMatch(/<p>Next up: (<!-- -->)?Group \w+<\/p>/);
  expect(html).not.toContain(CARD_NEXT_UP);
});

test("with the main series all read, the page names the next unread book in another group", async () => {
  const db = getDb();
  const dawn = ingestCandidate(db, { provider: "t", externalId: "group-1", title: "Group Dawn", authors: ["Group Testauthor"],
    isbns: [GROUP_ISBN], seriesName: "Group Saga", seriesPosition: 1 }).workId;
  const rising = ingestCandidate(db, { provider: "t", externalId: "group-2", title: "Group Rising", authors: ["Group Testauthor"],
    isbns: [], seriesName: "Group Saga", seriesPosition: 2 }).workId;
  upsertLibraryEntry(db, dawn, { status: "read" });
  upsertLibraryEntry(db, rising, { status: "read" });
  const id = db.select().from(series).all().find((s) => s.name === "Group Saga")!.id;
  await act(id, { intent: "hardcover_match" });
  await act(id, { intent: "compare_load" });
  // React separates literal text and expressions with comments in static markup.
  const html = (await renderPage(id)).replaceAll("<!-- -->", "");
  expect(html).toContain("<p>Main series done; also unread: Group Side One (Spinoff: Group Side Stories)</p>");
  expect(html).not.toMatch(/<p>Next up: /);
});

test("with no comparison (an unmatched series), the card keeps its Next up line", async () => {
  const id = seedSeries("Unmatched Card Saga", "9780000000210");
  const html = await renderPage(id);
  expect(html).toContain("Last read:");
  expect(html).toContain(CARD_NEXT_UP);
});

test("a Hardcover intent on an unknown series is a 404", async () => {
  await expect(act(987654, { intent: "hardcover_unlink" })).rejects.toMatchObject({ status: 404 });
});

test("a Hardcover intent with no series source is a 400", async () => {
  const id = seedSeries("No Source Saga", "9780000000207");
  const token = process.env.HARDCOVER_API_TOKEN;
  delete process.env.FIXTURE_PROVIDERS;
  delete process.env.HARDCOVER_API_TOKEN;
  try {
    await expect(act(id, { intent: "hardcover_unlink" })).rejects.toMatchObject({ status: 400 });
  } finally {
    process.env.FIXTURE_PROVIDERS = "1";
    if (token !== undefined) process.env.HARDCOVER_API_TOKEN = token;
  }
});

function managePanel(html: string): { open: boolean; inner: string } {
  const tag = html.match(/<details[^>]*id="manage-series"[^>]*>/)![0];
  const start = html.indexOf(tag);
  const end = html.indexOf("</details>", html.indexOf("Merge this series into another", start));
  return { open: /\bopen=""/.test(tag), inner: html.slice(start, end) };
}

test("the Manage series panel is closed by default and holds Rename and Delete series", async () => {
  const id = seedSeries("Panel Saga", "9780000000301");
  const html = await renderPage(id);
  const panel = managePanel(html);
  expect(panel.open).toBe(false);
  expect(panel.inner).toContain("Manage series</summary>");
  expect(panel.inner).toContain(">Rename<");
  expect(panel.inner).toContain(">Delete series<");
  expect(panel.inner).toContain(">Follow<");
  expect(panel.inner).toContain(">Find missing books<");
  expect(html.indexOf("Not followed")).toBeLessThan(html.indexOf('id="manage-series"'));
});

test("the panel opens when addAuthor is set, and not otherwise", async () => {
  const id = seedSeries("Panel Open Saga", "9780000000302");
  expect(managePanel(await renderPage(id)).open).toBe(false);
  expect(managePanel(await renderPage(id, "?addAuthor=zed")).open).toBe(true);
  expect(managePanel(await renderPage(id, "?mergeQ=zed")).open).toBe(true);
});

test("a Hardcover error shows outside the panel", async () => {
  const id = seedSeries("Panel Error Saga", "9780000000303");
  const html = await renderPage(id, "?hardcoverError=Boom%20failed");
  const panel = managePanel(html);
  expect(panel.open).toBe(true);
  expect(html).toContain("Boom failed");
  expect(panel.inner).not.toContain("Boom failed");
  expect(html.indexOf("Boom failed")).toBeLessThan(html.indexOf('id="manage-series"'));
});

test("the auth-rejected notice and the unmatched status show outside the closed panel", async () => {
  const id = seedSeries("Notice Saga", "9780000000304");
  const NOTICE = "Hardcover rejected the API token";
  const rejected = await renderPage(id, "", { hardcoverAuthRejected: true, hardcover: { status: "unmatched", name: null, slug: null } });
  expect(rejected).toContain(NOTICE);
  expect(rejected.indexOf(NOTICE)).toBeLessThan(rejected.indexOf('id="manage-series"'));
  expect(managePanel(rejected).inner).not.toContain(NOTICE);
  const ok = await renderPage(id, "", { hardcoverAuthRejected: false, hardcover: { status: "unmatched", name: null, slug: null } });
  expect(ok).not.toContain(NOTICE);
  const status = "Not matched on Hardcover";
  expect(ok).toContain(status);
  expect(ok.indexOf(status)).toBeLessThan(ok.indexOf('id="manage-series"'));
  expect(managePanel(ok).inner).not.toContain(status);
});
