import { readdirSync } from "node:fs";
import { expect, test } from "vitest";
import { pageTitle } from "../app/lib/page-title";

// These only redirect or send a file.
const NOT_PAGES = ["_app.tsx", "_app.export.tsx", "_app.follows.tsx"];
const pages = readdirSync("app/routes").filter((f) => f.startsWith("_app") && !NOT_PAGES.includes(f));

test.each(pages)("%s has its own title", async (file) => {
  const route = await import(`../app/routes/${file.replace(/\.tsx$/, "")}.tsx`);
  const [{ title }] = route.meta({ loaderData: undefined, params: { batchId: "7" } });
  expect(title).toMatch(/^.+ · Earmark$/);
});

test("a page about one thing is named for it", async () => {
  const [work, series, creator] = await Promise.all([
    import("../app/routes/_app.works.$id"), import("../app/routes/_app.series_.$id"), import("../app/routes/_app.creators_.$id"),
  ]) as any[];
  expect(work.meta({ loaderData: { w: { title: "Dune" } } })).toEqual(pageTitle("Dune"));
  expect(series.meta({ loaderData: { seriesName: "Dune Chronicles" } })).toEqual(pageTitle("Dune Chronicles"));
  expect(creator.meta({ loaderData: { creator: { name: "Frank Herbert" } } })).toEqual(pageTitle("Frank Herbert"));
});
