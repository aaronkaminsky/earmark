import { expect, test } from "@playwright/test";

test("the visible series name drives creation, searched or not", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Bug (a): type a name, create without ever pressing "Find books".
  await page.goto("/series/new");
  await page.fill('input[name="name"]', "Never Searched Series");
  await page.click("text=Create series");
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("h1")).toHaveText("Never Searched Series");

  // Bug (b): search first, then edit the name, then create.
  await page.goto("/series/new");
  await page.fill('input[name="name"]', "Stale Name");
  await page.fill('input[name="author"]', "Nobody At All");
  await page.click("text=Find books");
  await page.waitForURL(/\/series\/new\?/);
  expect(page.url()).toContain("Stale+Name");
  await page.fill('input[name="name"]', "Corrected Name");
  await page.click("text=Create series");
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("h1")).toHaveText("Corrected Name");
});
