import { expect, test, type Page } from "@playwright/test";

// A title/author/series reserved for this spec so other specs sharing the e2e database don't collide.
const jsonl = '{"title":"Paletteer One / Palette Testauthor.","authors":["Testauthor, Palette."],"isbns":[],"series":["Paletteer Saga ; bk. 1."]}';

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

async function seed(page: Page) {
  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);
}

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Search" });

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Cmd-K finds a book, series and creator by name and Enter opens the book", async ({ page }) => {
    await login(page);
    await seed(page);
    await page.goto("/series");
    await page.keyboard.press("Meta+K");
    const dialog = dialogOf(page);
    await expect(dialog).toBeVisible();
    await page.keyboard.type("Paletteer");
    await expect(dialog.getByRole("option", { name: /Paletteer One/ })).toBeVisible();
    await expect(dialog.getByRole("option", { name: "Paletteer Saga" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+K");
    await page.keyboard.type("Palette Testauthor");
    await expect(dialog.getByRole("option", { name: "Palette Testauthor" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.keyboard.press("Meta+K");
    await page.keyboard.type("Paletteer One");
    await expect(dialog.getByRole("option", { name: /Paletteer One/ })).toBeVisible();
    // The first row is "Search library for ...", so step down to the book.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/works\/\d+/);
  });

  test("Ctrl-K runs an action", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    await page.keyboard.press("Control+K");
    await page.keyboard.type("tidy");
    await dialogOf(page).getByRole("option", { name: "Tidy up" }).click();
    await page.waitForURL("/tidy");
  });

  test("typing A in the palette does not trigger the Add shortcut", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    await page.keyboard.press("Meta+K");
    const input = dialogOf(page).getByRole("combobox");
    await expect(input).toBeFocused();
    await page.keyboard.type("a");
    await expect(input).toHaveValue("a");
    await expect(page).toHaveURL("/series");
  });

  test("Cmd-K toggles from a text field and Escape closes", async ({ page }) => {
    await login(page);
    await page.goto("/library");
    await page.getByPlaceholder("Search title, author, series, notes").click();
    await page.keyboard.press("Meta+K");
    await expect(dialogOf(page)).toBeVisible();
    await page.keyboard.press("Meta+K");
    await expect(dialogOf(page)).toBeHidden();
    await page.keyboard.press("Meta+K");
    await expect(dialogOf(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialogOf(page)).toBeHidden();
  });

  test("the sidebar search box opens the palette without navigating", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    await page.locator("aside").getByRole("link", { name: /^Search/ }).click();
    await expect(dialogOf(page)).toBeVisible();
    await expect(page).toHaveURL("/series");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 412, height: 900 } });

  test("the Search tab opens the palette and the menu reaches Library", async ({ page }) => {
    await login(page);
    await page.locator("nav[aria-label=Tabs]").getByRole("link", { name: "Search" }).click();
    await expect(dialogOf(page)).toBeVisible();
    await expect(page).toHaveURL("/");
    await page.keyboard.press("Escape");
    await expect(dialogOf(page)).toBeHidden();
    await page.getByLabel("Menu").click();
    await page.getByRole("link", { name: "Library" }).click();
    await page.waitForURL("/library");
  });
});
