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

  await expect(page.getByRole("heading", { name: "Frank Herbert" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Dune", exact: true })).toBeVisible();

  await page.fill('input[name="name"]', "Frank Herbert Renamed");
  await page.click("button:has-text('Rename')");
  await expect(page.getByRole("heading", { name: "Frank Herbert Renamed" })).toBeVisible();

  // Rename back. This spec sorts SECOND (core-loop, creators, releases, …) and
  // e2e/releases.spec.ts depends on the creator being named "Frank Herbert" — the fixture
  // provider answers an author search only for that exact string. The suite shares one
  // database with workers: 1, so a rename left in place would break a later spec.
  await page.fill('input[name="name"]', "Frank Herbert");
  await page.click("button:has-text('Rename')");
  await expect(page.getByRole("heading", { name: "Frank Herbert", exact: true })).toBeVisible();
});
