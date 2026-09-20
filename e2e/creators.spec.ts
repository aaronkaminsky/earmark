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

test("attach a creator to a work, then re-role and remove it", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // core-loop imports Dune, so this work exists by the time this spec runs.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);

  try {
    await page.fill('input[name="name"]', "E2E Test Illustrator");
    await page.selectOption('select[aria-label="Role"]', "illustrator");
    await page.click("button:has-text('Add creator')");

    const row = page.locator("li", { hasText: "E2E Test Illustrator" });
    await expect(row).toBeVisible();
    await expect(row.locator("select")).toHaveValue("illustrator");

    await row.locator("select").selectOption("colorist");
    await row.locator("button", { hasText: "Set role" }).click();
    const rerolled = page.locator("li", { hasText: "E2E Test Illustrator" });
    await expect(rerolled.locator("select")).toHaveValue("colorist");
  } finally {
    // Remove it again: this spec runs before releases.spec.ts on a shared database, and a
    // stray creator on Dune Messiah would change what seriesAuthors returns for Dune Chronicles,
    // poisoning the rest of this run. Cleanup in finally so removal happens regardless of
    // assertion failures above.
    try {
      const rerolled = page.locator("li", { hasText: "E2E Test Illustrator" });
      await rerolled.locator("button", { hasText: "Remove" }).click();
    } catch {
      // Cleanup-only failure (e.g. the row never existed because the Add step above failed) —
      // don't let it mask the original assertion error from the try block above.
    }
  }
  await expect(page.locator("li", { hasText: "E2E Test Illustrator" })).toHaveCount(0);
});
