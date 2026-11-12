import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Tales Saga, a main series, three short
// stories, a collection (Tales Collected, imported here) and an "Untitled" placeholder.
const jsonl = '{"title":"Tales Collected / Tales Testauthor.","authors":["Testauthor, Tales."],"isbns":["9780000000349"],"series":["Tales Saga ; bk. 2.5."]}';

test("Contents: tick stories a collection holds, and they nest under it", async ({ page }) => {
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

  await page.goto("/?q=tales");
  await page.click("table >> text=Tales Saga");
  await page.waitForURL(/\/series\/\d+/);
  await openManage(page);
  await page.getByRole("button", { name: "Match now" }).click();
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const hidden = table.locator("details", { hasText: "Show 1 hidden" });
  await hidden.locator("summary").click();
  await expect(hidden).toContainText("Untitled — placeholder");

  const stories = table.locator("div.mb-4", { has: page.getByRole("heading", { name: /Short stories & novellas/ }) });
  await expect(stories.getByRole("heading")).toContainText("1/4");
  // The checklist lists story titles inside the collection's row, so find a row by its Hardcover title cell.
  const row = (title: string) => stories.locator("tbody > tr").filter({ has: page.locator("td:nth-child(2)", { hasText: new RegExp(`^${title}`) }) });
  await expect(row("Tale Gamma")).toContainText("missing");
  const collected = row("Tales Collected");
  await collected.getByLabel("Actions for Tales Collected").click();
  const toggle = collected.locator("details:not([data-row-menu]) > summary");
  await expect(toggle).toHaveText("Contents… (0)");

  // The checklist opens as a full-width row under the collection's row.
  await toggle.click();
  const checklist = stories.locator("tr", { has: page.getByRole("button", { name: "Save contents" }) });
  await checklist.getByLabel(/Tale Gamma/).check();
  await checklist.getByLabel(/Tale Alpha/).check();
  await checklist.getByRole("button", { name: "Save contents" }).click();

  await expect(toggle).toHaveText("Contents… (2)");
  await expect(stories.locator("tbody > tr").locator("td:nth-child(2)")).toHaveText([/^Tale Beta/, /^Tales Collected/, /^Tale Alpha/, /^Tale Gamma/]);
  await expect(row("Tale Alpha")).toContainText("in Tales Collected");
  await expect(row("Tale Gamma")).toContainText("in Tales Collected");
  await expect(row("Tale Beta")).toContainText("missing");
  await expect(stories.getByRole("heading")).toContainText("3/4");

  const foldToggle = collected.getByRole("button", { name: /stories$/ });
  await expect(foldToggle).toHaveText("▾ 2 stories");
  await foldToggle.click();
  await expect(foldToggle).toHaveText("▸ 2 stories");
  await expect(row("Tale Alpha")).toHaveCount(0);
  await expect(row("Tale Beta")).toHaveCount(1);
  await foldToggle.click();
  await expect(foldToggle).toHaveText("▾ 2 stories");
  await expect(row("Tale Alpha")).toHaveCount(1);
});
