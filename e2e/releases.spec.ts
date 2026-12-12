import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"Dune Messiah / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 2."]}',
].join("\n");

// A fixture author/series reserved for this spec (see app/providers/fixture.server.ts) so the
// bulk-dismiss test below always finds exactly two new candidates on check, regardless of what
// earlier specs sharing the e2e database have already imported or added.
const triageJsonl = '{"title":"Triage Awakening / Triage Testauthor.","authors":["Testauthor, Triage."],"isbns":[],"series":["Triage Chronicles ; bk. 1."]}';

test("follow → check → inbox → add → want-to-read", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  await page.goBack();
  await page.click("text=Process");
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=dune");
  await page.click("table >> text=Dune Chronicles");
  await openManage(page);
  await page.click("button:has-text('Follow')");
  await expect(page.locator("button:has-text('Archive')")).toBeVisible();

  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");
  await expect(page.getByRole("link", { name: "Open Dune Chronicles", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Expand all" }).click();

  const row = page.locator("li", { hasText: "God Emperor of Dune" });
  await expect(row).toBeVisible();
  await row.locator("button", { hasText: "Add to series" }).click();
  await expect(page.locator("li", { hasText: "God Emperor of Dune" })).toHaveCount(0);

  await page.goto("/?q=god emperor");
  await expect(page.locator("table")).toContainText("God Emperor of Dune");
  await expect(page.locator("table")).toContainText("want_to_read");

  await page.goto("/series?follow=active");
  await expect(page.locator("tr", { hasText: "Dune Chronicles" })).toBeVisible();
});

test("select all, untick one, dismiss the rest", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // By this point in the shared database other specs may have left import batches that were
  // staged but never processed, so a bare "text=Process" click could land on one of those
  // instead of this one — scope it to this batch's own row, as series-pickers.spec.ts does.
  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', triageJsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=triage");
  await page.click("table >> text=Triage Chronicles");
  await openManage(page);
  await page.click("button:has-text('Follow')");
  await expect(page.locator("button:has-text('Archive')")).toBeVisible();

  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");
  await expect(page.getByRole("link", { name: "Open Triage Chronicles", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Expand all" }).click();

  const group = page.locator("section").filter({ has: page.getByRole("link", { name: "Open Triage Chronicles", exact: true }) });
  // Each row also carries a hidden releaseId field for its own per-row add form, so scope to
  // the checkbox specifically rather than every input sharing this name.
  const boxes = group.locator('input[type="checkbox"][name="releaseId"]');
  await expect(boxes).toHaveCount(2);

  await group.getByLabel(/^Select all in /).check();
  await boxes.first().uncheck();
  await group.locator("button", { hasText: "Dismiss" }).click();

  await expect(boxes).toHaveCount(1);
});
