import { expect, test } from "@playwright/test";
import { followSeries, openSection } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Compare Saga, books 1-4 on the fixture
// series source. The import brings in book 1 and a "Deluxe" copy that is really book 2.
const jsonl = [
  '{"title":"Compare Dawn / Compare Testauthor.","authors":["Testauthor, Compare."],"isbns":["9780000000301"],"series":["Compare Saga ; bk. 1."]}',
  '{"title":"Compare Rising Deluxe Edition / Compare Testauthor.","authors":["Testauthor, Compare."],"isbns":["9780000000318"],"series":["Compare Saga ; bk. 9."]}',
].join("\n");

test("compare a series with Hardcover: pair an extra, use its position, add as read, dismiss and restore", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=compare");
  await page.click("table >> text=Compare Saga");
  await page.waitForURL(/\/series\/\d+/);
  await openSection(page, "Hardcover");
  await page.getByRole("button", { name: "Match now" }).click();

  // Matching doesn't fetch the member list, and page loads read only the cache: Load fetches it.
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();
  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const row = (title: string) => table.locator("tr", { hasText: title });
  await expect(row("Compare Dawn")).toContainText(/read|in progress/);
  await expect(row("Compare Fall")).toContainText("not in library");

  // Add book 3 as read while the (read) Deluxe copy still sits at #9: only a dated read event can
  // make book 3 the last read, since undated reads tie-break to the later position.
  const menu = async (title: string, within = row(title)) => {
    const details = within.locator("details[data-row-menu]").first();
    if (await details.evaluate((d: HTMLDetailsElement) => d.open)) return;
    await details.locator("summary").click();
  };
  await menu("Compare Fall");
  await row("Compare Fall").getByLabel("Status for Compare Fall").selectOption("read");
  await row("Compare Fall").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare Fall")).toContainText("read");
  await expect(page.locator("p", { hasText: "Last read:" })).toContainText("Compare Fall");

  // The Deluxe copy is really book 2: it sits in the list flagged as not in Hardcover's list. Pair it,
  // then take Hardcover's number from the paired row's panel.
  const deluxe = "Compare Rising Deluxe Edition";
  await expect(row(deluxe)).toHaveCount(1);
  await page.getByRole("button", { name: `Problem with ${deluxe}` }).click();
  await page.getByLabel(`Hardcover book that ${deluxe} is`).selectOption({ label: "2 · Compare Rising" });
  await page.getByRole("button", { name: `Pair ${deluxe}` }).click();
  await expect(page.getByRole("button", { name: `Problem with ${deluxe}` })).toHaveCount(0);
  const rising = table.locator("tr", { has: page.getByRole("link", { name: "Compare Rising", exact: true }) });
  await expect(rising).toContainText("read");
  await expect(rising).not.toContainText("→");
  await page.getByRole("button", { name: "Problem with Compare Rising" }).click();
  await expect(table.getByText("You have this at #9; Hardcover numbers it #2.")).toBeVisible();
  await expect(table.getByRole("button", { name: "Keep #9" })).toBeVisible();
  await expect(table.getByRole("button", { name: "Not this book" })).toBeVisible();
  await table.getByRole("button", { name: "Use #2" }).click();
  await expect(page.getByRole("button", { name: "Problem with Compare Rising" })).toHaveCount(0);
  await expect(table.getByRole("button", { name: "Use #2" })).toHaveCount(0);

  // Dismiss needs a follow; adding a dismissed book is the restore.
  await menu("Compare End");
  await expect(row("Compare End").getByRole("button", { name: "Add" })).toBeVisible();
  await expect(row("Compare End").getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await followSeries(page);
  await menu("Compare End");
  await row("Compare End").getByRole("button", { name: "Dismiss" }).click();
  await expect(row("Compare End")).toHaveCount(0);
  await page.getByText("Show 1 dismissed").click();
  await page.getByRole("button", { name: "Put back Compare End" }).click();
  await expect(row("Compare End")).toContainText("not in library");
  await menu("Compare End");
  await row("Compare End").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare End")).toContainText("read");
});

test("keeping your own number clears the triangle", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
  await page.goto("/?q=compare");
  await page.click("table >> text=Compare Saga");
  await page.waitForURL(/\/series\/\d+/);
  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const rising = table.locator("tr", { has: page.getByRole("link", { name: "Compare Rising", exact: true }) });
  await expect(rising).toBeVisible();
  await expect(page.getByRole("button", { name: "Problem with Compare Rising" })).toHaveCount(0);

  // Give the book a number Hardcover doesn't have, so the row is flagged again.
  await rising.locator("details[data-row-menu] summary").click();
  await rising.getByLabel("Position of Compare Rising Deluxe Edition", { exact: true }).fill("7");
  await rising.getByRole("button", { name: "Set position of Compare Rising Deluxe Edition", exact: true }).click();
  await page.getByRole("button", { name: "Problem with Compare Rising" }).click();
  await table.getByRole("button", { name: "Keep #7" }).click();
  await expect(page.getByRole("button", { name: "Problem with Compare Rising" })).toHaveCount(0);
  await expect(table.getByRole("button", { name: "Keep #7" })).toHaveCount(0);
  await expect(rising.locator("td").first()).toHaveText("7");
});
