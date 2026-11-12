import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Slow Saga, whose author search takes
// a few seconds, so the in-progress state of the Check button is observable.
const jsonl = '{"title":"Slow Dawn / Slow Testauthor.","authors":["Testauthor, Slow."],"isbns":[],"series":["Slow Saga ; bk. 1."]}';

test("Check runs in the background: the button shows progress, then the inbox fills", async ({ page }) => {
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

  await page.goto("/?q=slow");
  await page.click("table >> text=Slow Saga");
  await page.waitForURL(/\/series\/\d+/);
  const seriesUrl = page.url();
  await openManage(page);
  await page.click("button:has-text('Follow')");
  await expect(page.locator("button:has-text('Archive')")).toBeVisible();

  try {
    await page.goto("/releases");
    await page.click("button:has-text('Check for new releases')");
    // The click returns at once; the check is still waiting on the slow search.
    const checking = page.getByRole("button", { name: /^Checking… \d+ of \d+ follows$/ });
    await expect(checking).toBeVisible();
    await expect(checking).toBeDisabled();
    await expect(page.getByRole("button", { name: "Check for new releases" })).toHaveCount(0);

    // The page refreshes itself until the check ends: the button comes back and the result is in.
    await expect(page.getByRole("button", { name: "Check for new releases" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: "Open Slow Saga", exact: true })).toBeVisible();
    await expect(page.getByText(/last checked \d{4}-\d{2}-\d{2}/)).toBeVisible();
  } finally {
    // Keep the slow follow out of later specs' checks, even when an assertion above failed.
    await page.goto(seriesUrl);
    await openManage(page);
    await page.click("button:has-text('Archive')");
    await expect(page.locator("button:has-text('Resume watching')")).toBeVisible();
  }
});
