import { expect, test } from "@playwright/test";
import { seriesAction } from "./manage";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"The Incrementalists / Steven Brust.","authors":["Brust, Steven."],"isbns":["9780765334220"],"series":["Solo Series ; bk. 1."]}',
].join("\n");

test("series list, rename, merge, and undo", async ({ page }) => {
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
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/series");
  await expect(page.locator("table")).toContainText("Dune Chronicles");
  await expect(page.locator("table")).toContainText("Solo Series");

  await page.click("table >> text=Solo Series");
  await seriesAction(page, "Rename…");
  // A taken name says so in place, keeps what was typed, and links to the other series.
  await page.fill('input[name="name"]', "Dune Chronicles");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  const taken = page.getByRole("alert").filter({ hasText: 'Another series is already called "Dune Chronicles".' });
  await expect(taken).toBeVisible();
  await expect(taken.getByRole("button", { name: "Merge this series into it" })).toBeVisible();
  await expect(page.locator("h1")).toContainText("Solo Series");
  await expect(page.locator('input[name="name"]')).toHaveValue("Dune Chronicles");

  await page.fill('input[name="name"]', "Solo Series Renamed");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.locator("h1")).toContainText("Solo Series Renamed");

  await seriesAction(page, "Merge into another series…");
  await page.selectOption("select[name=targetId]", { label: "Dune Chronicles" });
  await page.click("button:has-text('Merge this series into selected')");
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("h1")).toContainText("Dune Chronicles");
  const toast = page.locator("div.fixed[aria-live=polite]");
  await expect(toast).toContainText('Merged series "Solo Series Renamed" into "Dune Chronicles"');

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator("h1")).toContainText("Solo Series Renamed");

  await page.goto("/series");
  await expect(page.locator("table")).toContainText("Solo Series Renamed");
});
