import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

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
  await openManage(page);
  await page.getByRole("button", { name: "Match now" }).click();

  // Matching doesn't fetch the member list, and page loads read only the cache: Load fetches it.
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();
  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const row = (title: string) => table.locator("tr", { hasText: title });
  await expect(row("Compare Dawn")).toContainText("✓");
  await expect(row("Compare Fall")).toContainText("missing");

  // Add book 3 as read while the (read) Deluxe copy still sits at #9: only a dated read event can
  // make book 3 the last read, since undated reads tie-break to the later position.
  const menu = async (title: string, within = row(title)) => {
    const details = within.locator("details[data-row-menu]").first();
    if (await details.evaluate((d: HTMLDetailsElement) => d.open)) return;
    await page.keyboard.press("Escape");
    await details.locator("summary").click();
  };
  await menu("Compare Fall");
  await row("Compare Fall").getByLabel("Status for Compare Fall").selectOption("read");
  await row("Compare Fall").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare Fall")).toContainText("✓");
  await expect(page.locator("p", { hasText: "Last read:" })).toContainText("Compare Fall");

  // The Deluxe copy is really book 2: pair it, then take Hardcover's position.
  await menu("Compare Rising Deluxe Edition", table.locator("li", { hasText: "Compare Rising Deluxe Edition" }));
  await page.getByLabel("Hardcover book that Compare Rising Deluxe Edition is").selectOption({ label: "2 · Compare Rising" });
  await page.getByRole("button", { name: "Pair Compare Rising Deluxe Edition" }).click();
  await expect(row("Compare Rising")).toContainText("Compare Rising Deluxe Edition");
  await menu("Compare Rising");
  await row("Compare Rising").getByRole("button", { name: "Use 2" }).click();
  await menu("Compare Rising");
  await expect(row("Compare Rising").getByRole("button", { name: "Use 2" })).toHaveCount(0);

  // Dismiss needs a follow; adding a dismissed book is the restore.
  await menu("Compare End");
  await expect(row("Compare End").getByRole("button", { name: "Add" })).toBeVisible();
  await expect(row("Compare End").getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await openManage(page);
  await page.click("button:has-text('Follow')");
  await menu("Compare End");
  await row("Compare End").getByRole("button", { name: "Dismiss" }).click();
  await expect(row("Compare End")).toHaveCount(0);
  await page.getByText("Show 1 dismissed").click();
  await page.getByRole("button", { name: "Put back Compare End" }).click();
  await expect(row("Compare End")).toContainText("missing");
  await menu("Compare End");
  await row("Compare End").getByRole("button", { name: "Add" }).click();
  await expect(row("Compare End")).toContainText("✓");
});
