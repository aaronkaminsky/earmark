import { expect, test } from "@playwright/test";
import { followSeries, openSection } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Compare Saga, books 1-4 on the fixture
// series source. The import brings in book 1 and a "Deluxe" copy that is really book 2.
const jsonl = [
  '{"title":"Compare Dawn / Compare Testauthor.","authors":["Testauthor, Compare."],"isbns":["9780000000301"],"series":["Compare Saga ; bk. 1."]}',
  '{"title":"Compare Rising Deluxe Edition / Compare Testauthor.","authors":["Testauthor, Compare."],"isbns":["9780000000318"],"series":["Compare Saga ; bk. 9."]}',
].join("\n");

test("compare a series with Hardcover: pair an extra, use or keep its position, add as read, dismiss and restore", async ({ page }) => {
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
  const row = (title: string) => table.locator("tr").filter({ has: page.locator("td:nth-child(3)", { hasText: title }) });
  await expect(row("Compare Dawn")).toContainText(/read|in progress/);
  await expect(row("Compare Fall")).toContainText("not in library");

  // Add book 3 as read while the (read) Deluxe copy still sits at #9: read up to is the furthest number,
  // not the latest read, so it moves to book 3 only once the copy takes its real number below.
  const menu = async (title: string, within = row(title)) => {
    const details = within.locator("details[data-row-menu]").first();
    if (await details.evaluate((d: HTMLDetailsElement) => d.open)) return;
    await details.locator("summary").click();
  };
  await menu("Compare Fall");
  await row("Compare Fall").getByLabel("Status for Compare Fall").selectOption("read");
  await row("Compare Fall").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare Fall")).toContainText("read");
  await expect(page.locator("p", { hasText: "Read up to:" })).toContainText(
    "Compare Rising Deluxe Edition");

  // The Deluxe copy is really book 2: it sits in the list flagged as not in Hardcover's list. Pair it,
  // then take Hardcover's number from the paired row's panel.
  const deluxe = "Compare Rising Deluxe Edition";
  await expect(row(deluxe)).toHaveCount(1);
  await page.getByRole("button", { name: `Problem with ${deluxe}` }).click();
  await page.locator("[id^=panel-]").getByLabel(`Hardcover book that ${deluxe} is`).selectOption({ label: "2 · Compare Rising" });
  await page.locator("[id^=panel-]").getByRole("button", { name: `Pair ${deluxe}` }).click();
  // Paired, it takes Hardcover's row and keeps its own title there.
  await expect(row(deluxe)).toHaveCount(1);
  await expect(page.locator("[id^=panel-]")).toHaveCount(0);
  const rising = row(deluxe);
  await expect(rising).toContainText("read");
  await expect(rising).not.toContainText("→");
  await page.getByRole("button", { name: `Problem with ${deluxe}` }).click();
  await expect(table.getByText("You have this at #9; Hardcover numbers it #2.")).toBeVisible();
  await expect(table.getByRole("button", { name: "Keep #9" })).toBeVisible();
  await expect(table.getByRole("button", { name: "Not this book" })).toBeVisible();
  await table.getByRole("button", { name: "Use #2" }).click();
  await expect(page.getByRole("button", { name: `Problem with ${deluxe}` })).toHaveCount(0);
  await expect(table.getByRole("button", { name: "Use #2" })).toHaveCount(0);
  await expect(page.locator("p", { hasText: "Read up to:" })).toContainText("Compare Fall");

  // Give the book a number Hardcover doesn't have, so the row is flagged again, and keep it.
  await menu("Compare Rising");
  await rising.getByLabel("Position of Compare Rising Deluxe Edition", { exact: true }).fill("7");
  await rising.getByRole("button", { name: "Set position of Compare Rising Deluxe Edition", exact: true }).click();
  await page.getByRole("button", { name: `Problem with ${deluxe}` }).click();
  await table.getByRole("button", { name: "Keep #7" }).click();
  await expect(page.getByRole("button", { name: `Problem with ${deluxe}` })).toHaveCount(0);
  await expect(table.getByRole("button", { name: "Keep #7" })).toHaveCount(0);
  await expect(rising.locator("td").first()).toHaveText("7");
  await page.keyboard.press("Escape");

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

  // A second copy of a book is merged from its row's panel, and the page stays where it was.
  const seriesUrl = page.url();
  await page.goto("/add");
  const form = page.getByRole("form", { name: "Add a book by hand" });
  if (!(await form.isVisible())) await page.locator("summary", { has: page.getByText(/hand/) }).click();
  await form.getByLabel("Title").fill("Compare End (Signed)");
  await form.getByLabel(/^Authors/).fill("Compare Testauthor");
  await form.getByLabel(/^Series/).selectOption({ label: "Compare Saga" });
  await form.getByLabel(/^Number/).fill("4");
  await form.locator('select[name="status"]').selectOption("read");
  await form.getByRole("button").click();
  await page.waitForURL(/\/works\/\d+/);
  await page.goto(seriesUrl);
  await expect(row("Compare End")).toContainText("2 copies");
  await page.getByRole("button", { name: /^Problem with Compare End/ }).click();
  const panel = page.locator("[id^=panel-]");
  await panel.getByText("Merge A and B…").click();
  const preview = panel.getByRole("region", { name: "Merge preview" });
  await preview.getByRole("radio", { name: /\("Compare End"\)$/ }).check();
  await expect(preview.getByRole("group", { name: "Combined result" })).toContainText("Status: Read");
  await page.screenshot({ path: "test-results/merge-copies.png", fullPage: true });
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 412, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(412);
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/merge-copies-phone.png", fullPage: true });
  await page.setViewportSize(desktop);
  await preview.getByRole("button", { name: "Confirm merge" }).click();
  await expect(row("Compare End")).not.toContainText("copies");
  await expect(row("Compare End")).toHaveCount(1);
  expect(page.url()).toBe(seriesUrl);

  // Undo returns to the series with both copies back.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row("Compare End")).toContainText("2 copies");
  expect(new URL(page.url()).pathname).toBe(new URL(seriesUrl).pathname);
});
