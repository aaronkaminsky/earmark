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

// Right after a navigation the shortcut listener may not be attached yet, so retry the press.
async function openPalette(page: Page, key = "Meta+K") {
  const dialog = dialogOf(page);
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.keyboard.press(key);
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  return dialog;
}

// Open then close once, which proves the page has hydrated before a click-to-open.
async function waitForHydration(page: Page) {
  await openPalette(page);
  await page.keyboard.press("Escape");
  await expect(dialogOf(page)).toBeHidden();
}

const bookOption = (dialog: ReturnType<typeof dialogOf>) => dialog.locator('[cmdk-item][data-value^="work-"]');

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Cmd-K finds a book, series and creator by name and Enter opens the book", async ({ page }) => {
    await login(page);
    await seed(page);
    await page.goto("/series");
    const dialog = await openPalette(page);
    await page.keyboard.type("Paletteer");
    await expect(bookOption(dialog).filter({ hasText: "Paletteer One" })).toBeVisible();
    await expect(dialog.getByRole("option", { name: "Paletteer Saga", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await openPalette(page);
    await page.keyboard.type("Palette Testauthor");
    await expect(dialog.getByRole("option", { name: "Palette Testauthor", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await openPalette(page);
    await page.keyboard.type("Paletteer One");
    const book = bookOption(dialog).filter({ hasText: "Paletteer One" });
    await expect(book).toBeVisible();
    await expect(book).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/works\/\d+/);
  });

  test("Ctrl-K runs an action", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    const dialog = await openPalette(page, "Control+K");
    await page.keyboard.type("tidy");
    await dialog.getByRole("option", { name: "Tidy up", exact: true }).click();
    await page.waitForURL("/tidy");
  });

  test("typing A in the palette does not trigger the Add shortcut", async ({ page }) => {
    await login(page);
    await page.goto("/series");
    const dialog = await openPalette(page);
    const input = dialog.getByRole("combobox");
    await expect(input).toBeFocused();
    await page.keyboard.type("a");
    await expect(input).toHaveValue("a");
    await expect(page).toHaveURL("/series");
  });

  test("Cmd-K toggles from a text field and Escape closes", async ({ page }) => {
    await login(page);
    await page.goto("/library");
    await page.getByPlaceholder("Search title, author, series, notes").click();
    await openPalette(page);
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
    await waitForHydration(page);
    await page.locator("aside").getByRole("link", { name: /^Search/ }).click();
    await expect(dialogOf(page)).toBeVisible();
    await expect(page).toHaveURL("/series");
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 412, height: 900 } });

  test("the Search tab opens the palette and the menu reaches Library", async ({ page }) => {
    await login(page);
    await waitForHydration(page);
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
