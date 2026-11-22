import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

// The e2e specs share one database, so this spec creates its own uniquely-named series
// rather than asserting against series other specs import, rename or merge.
const OWN = "Zz Picker Own Series";
const TARGET = "Zz Picker Target Series";

const jsonl = '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}\n'
  + '{"title":"Dune Messiah / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}';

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

  // A reserved fixture author no other spec imports, so "Find missing books" below has
  // deterministic candidates left over — Herbert's are already fully imported by other specs
  // sharing this database.
  await page.goto("/add?q=Jhereg");
  const jheregRow = page.locator("li", { hasText: "Jhereg" });
  await jheregRow.locator("select").selectOption("want_to_read");
  await jheregRow.locator("button", { hasText: "Add" }).click();
  await page.waitForURL(/\/works\/\d+/);

  await createSeries(page, TARGET);
  await createSeries(page, OWN);
  const ownUrl = page.url();

  await openManage(page);
  // Nothing is offered until an author is searched — the point of replacing the ~800-option dropdown.
  await expect(page.locator("body")).toContainText("Search by author or title to find books");

  // A bare LIKE wildcard must not match everything.
  await page.fill('input[name="addAuthor"]:not([type=hidden])', "%");
  await page.click("button:has-text('Find books')");
  await expect(page.locator("body")).toContainText('Nothing matching "%"');

  await page.fill('input[name="addAuthor"]:not([type=hidden])', "Herbert");
  await page.click("button:has-text('Find books')");
  const dune = page.getByLabel("Select Dune", { exact: true });
  const duneMessiah = page.getByLabel("Select Dune Messiah", { exact: true });
  // locator.count() does not auto-wait, so wait for a known row before counting or asserting on the set.
  await dune.waitFor();
  await expect(duneMessiah).toBeVisible();

  await dune.check();
  await duneMessiah.check();
  await expect(page.getByRole("button", { name: "Add 2 selected" })).toBeVisible();

  // Other e2e specs also seed Herbert-authored, currently-unseries'd works (Children of Dune,
  // God Emperor of Dune), so the full count is whatever is visible now, not a fixed number.
  const total = await page.locator('input[name="workId"]').count();
  await page.getByLabel("Select all", { exact: true }).check();
  await expect(page.getByRole("button", { name: `Add ${total} selected` })).toBeVisible();

  await page.getByRole("button", { name: `Add ${total} selected` }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);
  await expect(page.locator("ol").getByRole("link", { name: "Dune", exact: true })).toBeVisible();
  await expect(page.locator("ol").getByRole("link", { name: "Dune Messiah", exact: true })).toBeVisible();
  // The search survives the add, so the next book is one click away rather than one retype.
  // The redirect's ?addAuthor= makes both this GET form and the merge GET form render a hidden
  // addAuthor input, so the qualifier is needed to avoid a Playwright strict-mode violation.
  await expect(page.locator('input[name="addAuthor"]:not([type=hidden])')).toHaveValue("Herbert");

  // Bring the reserved Dragaera author into this series too, so "Find missing books" below
  // has a Brust-authored work to search from.
  await page.fill('input[name="addAuthor"]:not([type=hidden])', "Brust");
  await page.click("button:has-text('Find books')");
  const jhereg = page.getByLabel("Select Jhereg", { exact: true });
  await jhereg.waitFor();
  await jhereg.check();
  await page.getByRole("button", { name: "Add 1 selected" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);
  await expect(page.locator("ol").getByRole("link", { name: "Jhereg", exact: true })).toBeVisible();

  // Find missing books: the fixture provider answers an author search for this series.
  await openManage(page);
  await page.getByRole("button", { name: "Find missing books" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);

  const yendi = page.getByLabel("Select Yendi", { exact: true });
  const teckla = page.getByLabel("Select Teckla", { exact: true });
  await yendi.waitFor();
  await expect(teckla).toBeVisible();
  await expect(page.locator('input[name="releaseId"]')).toHaveCount(2);

  await yendi.check();
  await page.getByRole("button", { name: "Add 1 selected to this series" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);
  await expect(page.locator("ol").getByRole("link", { name: "Yendi", exact: true })).toBeVisible();

  await page.getByLabel("Select Teckla", { exact: true }).check();
  await page.getByRole("button", { name: "Dismiss 1 selected" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);

  // Dismissed candidates must not come back on a second look.
  await openManage(page);
  await page.getByRole("button", { name: "Find missing books" }).click();
  await page.waitForURL(/\/series\/\d+(\?|$)/);
  await expect(page.locator('input[name="releaseId"]')).toHaveCount(0);

  // Merge-target filtering narrows the select rather than listing every series.
  await openManage(page);
  await page.fill('input[name="mergeQ"]:not([type=hidden])', TARGET);
  await page.click("button:has-text('Filter')");
  await expect(page.locator("select[name=targetId] option")).toHaveCount(1);
  await expect(page.locator("select[name=targetId]")).toContainText(TARGET);

  // The work page's series picker filters by name too. Dune is now in OWN, so TARGET is
  // the series it can still be added to.
  // The work page now has two "Filter" buttons (creator and series pickers), so the click
  // must be scoped to the form holding seriesQ or it can hit the wrong one.
  await page.goto(ownUrl);
  await page.locator("ol").getByRole("link", { name: "Dune", exact: true }).click();
  await page.waitForURL(/\/works\/\d+/);
  // The series picker sits behind the Series section's Edit; the filter's GET keeps it open.
  await page.getByLabel("Edit Series").click();
  const seriesFilterForm = page.locator("form", { has: page.locator('input[name="seriesQ"]') });
  await seriesFilterForm.locator('input[name="seriesQ"]').fill(TARGET);
  await seriesFilterForm.getByRole("button", { name: "Filter" }).click();
  await expect(page.locator("select[name=seriesId] option")).toHaveCount(1);
  await expect(page.locator("select[name=seriesId]")).toContainText(TARGET);
  await expect(page.locator("select[name=seriesId]")).toBeVisible();
});
