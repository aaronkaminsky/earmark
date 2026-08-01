import { expect, test } from "@playwright/test";

// The e2e specs share one database, so this spec creates its own uniquely-named series
// rather than asserting against series other specs import, rename or merge.
const OWN = "Zz Picker Own Series";
const TARGET = "Zz Picker Target Series";

const jsonl = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}';

async function createSeries(page: import("@playwright/test").Page, name: string) {
  await page.goto("/series/new");
  await page.fill('input[name="name"]', name);
  await page.click("button:has-text('Create series')");
  await page.waitForURL(/\/series\/\d+$/);
}

test("add a book to a series by author search, and filter both series pickers", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Make sure the Dune works exist; ingest is idempotent, so re-running is harmless.
  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await createSeries(page, TARGET);
  await createSeries(page, OWN);
  const ownUrl = page.url();

  // Nothing is offered until an author is searched — the point of replacing the ~800-option dropdown.
  await expect(page.locator("body")).toContainText("Search by author or title to find books");

  // A bare LIKE wildcard must not match everything.
  await page.fill('input[name="addAuthor"]', "%");
  await page.click("button:has-text('Find books')");
  await expect(page.locator("body")).toContainText('Nothing matching "%"');

  await page.fill('input[name="addAuthor"]', "Herbert");
  await page.click("button:has-text('Find books')");
  const candidate = page.locator("li", { hasText: /^Dune — Frank Herbert/ });
  await expect(candidate).toBeVisible();

  await candidate.getByRole("checkbox").check();
  await expect(page.getByRole("button", { name: "Add 1 selected" })).toBeVisible();
  await page.getByRole("button", { name: "Add 1 selected" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);
  await expect(page.locator("ol")).toContainText("Dune");
  // The search survives the add, so the next book is one click away rather than one retype.
  await expect(page.locator('input[name="addAuthor"]:not([type=hidden])')).toHaveValue("Herbert");

  // Merge-target filtering narrows the select rather than listing every series.
  await page.fill('input[name="mergeQ"]', TARGET);
  await page.click("button:has-text('Filter')");
  await expect(page.locator("select[name=targetId] option")).toHaveCount(1);
  await expect(page.locator("select[name=targetId]")).toContainText(TARGET);

  // The work page's series picker filters by name too. Dune is now in OWN, so TARGET is
  // the series it can still be added to.
  await page.goto(ownUrl);
  await page.locator("ol").getByRole("link", { name: "Dune", exact: true }).click();
  await page.waitForURL(/\/works\/\d+/);
  await page.fill('input[name="seriesQ"]', TARGET);
  await page.click("button:has-text('Filter')");
  await expect(page.locator("select[name=seriesId] option")).toHaveCount(1);
  await expect(page.locator("select[name=seriesId]")).toContainText(TARGET);
});
