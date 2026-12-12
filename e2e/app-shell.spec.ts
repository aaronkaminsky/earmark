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
    // The layout persists across navigation, so the menu must close itself on a pick.
    await expect(page.locator("aside").getByRole("link", { name: "Scan" })).toBeHidden();
  });

  test("A opens Add from the page but not while typing in search", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    await page.locator("body").click({ position: { x: 600, y: 5 } });
    await page.keyboard.press("a");
    await page.waitForURL("/add");

    await page.goto("/");
    await page.goto("/library");
    const search = page.getByPlaceholder("Search title, author, series, notes");
    await search.click();
    await page.keyboard.type("a");
    await expect(search).toHaveValue("a");
    await expect(page).toHaveURL("/library");

    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Meta+a");
    await expect(page).toHaveURL("/library");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 412, height: 900 } });

  test("phone shows tab bar and menu instead of the sidebar", async ({ page }) => {
    await login(page);
    await expect(page.locator("nav[aria-label=Main]")).toBeHidden();
    const tabs = page.locator("nav[aria-label=Tabs]");
    await expect(tabs).toBeVisible();
    await page.getByLabel("Menu").click();
    await page.getByRole("link", { name: "Library" }).click();
    await page.waitForURL("/library");
    await page.getByLabel("Menu").click();
    await page.getByRole("group").getByRole("link", { name: "Series" }).click();
    await page.waitForURL("/series");
    await page.getByLabel("Menu").click();
    await page.getByRole("link", { name: "Creators" }).click();
    await page.waitForURL("/creators");
    await expect(page.getByRole("link", { name: "Follows" })).toBeHidden();
  });

  test("the tab bar never covers the end of a page", async ({ page }) => {
    await login(page);
    // Short enough that /scan overflows, so the bar could cover its end if the padding were missing.
    await page.setViewportSize({ width: 412, height: 420 });
    // The e2e database starts empty, so measure the page content's last element rather than a table row.
    await page.goto("/scan");
    const lastRow = page.locator("main > * > *").last();
    await expect(lastRow).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const row = await lastRow.boundingBox();
    const bar = await page.locator("nav[aria-label=Tabs]").boundingBox();
    expect(row && bar).toBeTruthy();
    expect(row!.y + row!.height).toBeLessThanOrEqual(bar!.y);
  });
});
