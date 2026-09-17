import { expect, test } from "@playwright/test";

test("browse creators, open one, rename it", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Earlier specs import Dune, so Frank Herbert exists by the time this runs. The suite
  // shares one database and runs with workers: 1, so specs depend on earlier specs' data.
  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Herbert");
  await page.click("button:has-text('Search')");

  const row = page.getByRole("link", { name: "Frank Herbert", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);

  await expect(page.getByRole("heading", { name: "Frank Herbert", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Dune", exact: true })).toBeVisible();

  try {
    await page.fill('input[name="name"]', "Frank Herbert Renamed");
    await page.click("button:has-text('Rename')");
    await expect(page.getByRole("heading", { name: "Frank Herbert Renamed" })).toBeVisible();
  } finally {
    // Restore the name whatever happened above: creators.spec.ts runs second, and
    // releases.spec.ts needs this creator named exactly "Frank Herbert" because the
    // fixture provider matches that string. A failure between the two renames would
    // otherwise poison every later spec in this run (the e2e database is reset before
    // each fresh run, so it wouldn't carry over to the next one).
    await page.fill('input[name="name"]', "Frank Herbert");
    await page.click("button:has-text('Rename')");
  }
  await expect(page.getByRole("heading", { name: "Frank Herbert", exact: true })).toBeVisible();
});
