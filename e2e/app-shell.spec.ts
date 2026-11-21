import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("desktop sidebar navigates and the More menu opens", async ({ page }) => {
    await login(page);
    await page.locator("nav[aria-label=Main]").getByRole("link", { name: "Series" }).click();
    await page.waitForURL("/series");
    await page.getByLabel("More").click();
    await page.getByRole("link", { name: "Import" }).click();
    await page.waitForURL("/import");
  });

  test("A opens Add from the page but not while typing in search", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    await page.locator("body").click({ position: { x: 600, y: 5 } });
    await page.keyboard.press("a");
    await page.waitForURL("/add");

    await page.goto("/");
    const search = page.getByRole("searchbox", { name: "Search library" });
    await search.click();
    await page.keyboard.type("a");
    await expect(search).toHaveValue("a");
    await expect(page).toHaveURL("/");

    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Meta+a");
    await expect(page).toHaveURL("/");
  });
});
