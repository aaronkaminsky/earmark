import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): the fixture series source knows only
// Canon Saga, so every other spec keeps its author-search behaviour.
const canonJsonl = '{"title":"Canon Dawn / Canon Testauthor.","authors":["Testauthor, Canon."],"isbns":["9780000000101"],"series":["Canon Saga ; bk. 1."]}';

test("a Hardcover-matched series surfaces exactly its missing books, and the match can be unlinked and set", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', canonJsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=canon");
  await page.click("table >> text=Canon Saga");
  await page.waitForURL(/\/series\/\d+/);
  const seriesUrl = page.url();
  await openManage(page);
  await page.click("button:has-text('Follow')");
  await expect(page.locator("button:has-text('Archive')")).toBeVisible();

  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");
  await expect(page.getByRole("link", { name: "Open Canon Saga", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Expand all" }).click();
  const group = page.locator("section").filter({ has: page.getByRole("link", { name: "Open Canon Saga", exact: true }) });
  await expect(group.locator("li")).toHaveCount(3);
  for (const t of ["Canon Rising", "Canon Fall", "Canon End"]) await expect(group.locator("li", { hasText: t })).toHaveCount(1);
  await expect(group.locator("li", { hasText: "Canon Dawn" })).toHaveCount(0);

  await page.goto(seriesUrl);
  await expect(page.getByText("Hardcover:")).toBeVisible();
  await expect(page.getByRole("link", { name: "Canon Saga" })).toHaveAttribute("href", "https://hardcover.app/series/canon-saga");

  await openManage(page);
  await page.getByRole("button", { name: "Unlink" }).click();
  await expect(page.getByText("Not matched on Hardcover · using author search")).toBeVisible();

  await page.getByLabel("Hardcover series URL or id").fill("https://hardcover.app/series/canon-saga");
  await page.getByRole("button", { name: "Use this Hardcover series" }).click();
  await expect(page.getByText("(set manually)")).toBeVisible();
});
