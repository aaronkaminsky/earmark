import { expect, test, type Page } from "@playwright/test";

const shelfJsonl = '{"title":"Shelf One / Shelf Testauthor.","authors":["Testauthor, Shelf."],"isbns":[],"series":["Shelf Saga ; bk. 1."]}';

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

const shelfGroup = (page: Page) =>
  page.locator("section").filter({ has: page.getByRole("link", { name: "Shelf Saga", exact: true }) });
// Clicking the summary's count, not its link: the link navigates instead of toggling.
const toggleShelf = (page: Page) => shelfGroup(page).locator("summary").getByText(/^\(\d+\)$/).click();

// Serial: the first test imports and follows Shelf Saga; the later ones triage its remaining rows.
test.describe.serial("releases groups", () => {
  test("groups start collapsed; expand all, collapse all, and a group stays open after an add", async ({ page }) => {
    await login(page);
    await page.goto("/import");
    await page.fill('textarea[name="jsonl"]', shelfJsonl);
    await page.click("text=Stage import");
    await page.waitForURL(/\/import\/\d+/);
    const batchId = page.url().match(/\/import\/(\d+)/)![1];
    await page.goBack();
    await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
      .getByRole("button", { name: "Process" }).click();
    await page.waitForURL(/\/import\/\d+/);

    await page.goto("/?q=shelf");
    await page.click("table >> text=Shelf Saga");
    await page.click("button:has-text('Follow')");
    await expect(page.locator("button:has-text('Archive')")).toBeVisible();

    await page.goto("/releases");
    await page.click("button:has-text('Check for new releases')");

    const rows = shelfGroup(page).locator("li");
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toBeHidden();

    await page.getByRole("button", { name: "Expand all" }).click();
    await expect(rows.first()).toBeVisible();
    await page.getByRole("button", { name: "Collapse all" }).click();
    await expect(rows.first()).toBeHidden();

    await expect(page.getByRole("button", { name: "Expand all" })).toBeVisible();
    await toggleShelf(page);
    await expect(rows.first()).toBeVisible();
    await shelfGroup(page).locator("li", { hasText: "Shelf Two" }).getByRole("button", { name: "Library only" }).click();
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toBeVisible();
  });

  test("an expanded group is still open after Other series… and Back", async ({ page }) => {
    await login(page);
    await page.goto("/releases");
    const rows = shelfGroup(page).locator("li");
    await expect(rows.first()).toBeHidden();
    await expect(page.getByRole("button", { name: "Expand all" })).toBeVisible();
    await toggleShelf(page);
    await expect(rows.first()).toBeVisible();

    await shelfGroup(page).locator("li", { hasText: "Shelf Three" }).getByRole("button", { name: "Other series…" }).click();
    await page.waitForURL(/\/works\/\d+/);
    await page.goBack();
    await page.waitForURL(/\/releases$/);
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toBeVisible();
  });
});
