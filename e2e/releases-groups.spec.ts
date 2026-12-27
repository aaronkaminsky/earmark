import { expect, test, type Page } from "@playwright/test";
import { followSeries } from "./manage";

const shelfJsonl = '{"title":"Shelf One / Shelf Testauthor.","authors":["Testauthor, Shelf."],"isbns":[],"series":["Shelf Saga ; bk. 1."]}';

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

const shelfGroup = (page: Page) =>
  page.locator("section").filter({ has: page.getByRole("link", { name: "Open Shelf Saga", exact: true }) });
const toggleShelf = (page: Page) => shelfGroup(page).locator("summary").click();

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
    await followSeries(page);

    await page.goto("/releases");
    await page.click("button:has-text('Check for new releases')");

    const rows = shelfGroup(page).locator("li:not([data-settled])");
    await expect(rows).toHaveCount(5);
    await expect(rows.first()).toBeHidden();
    // The series link lives outside <summary> and is reachable while the group is collapsed.
    await expect(shelfGroup(page).locator("summary").getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Shelf Saga", exact: true })).toBeVisible();
    // It precedes <details> in the DOM, so Tab reaches it before an expanded group's rows.
    expect(await shelfGroup(page).evaluate((section) =>
      section.firstElementChild?.matches("a") && section.firstElementChild.nextElementSibling?.matches("details"))).toBe(true);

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
    // It leaves a line in its place, which leads to the book. An add can't be undone.
    const line = shelfGroup(page).locator("li[data-settled]");
    await expect(line).toContainText('Added "Shelf Two"');
    await expect(line.getByRole("button")).toHaveCount(0);
    await line.getByRole("link", { name: "Open" }).click();
    await expect(page.getByRole("heading", { name: "Shelf Two" })).toBeVisible();
  });

  test("an expanded group is still open after Other series… and Back", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await login(page);
    await page.goto("/releases");
    const rows = shelfGroup(page).locator("li:not([data-settled])");
    await expect(rows.first()).toBeHidden();
    await expect(page.getByRole("button", { name: "Expand all" })).toBeVisible();
    await toggleShelf(page);
    await expect(rows.first()).toBeVisible();

    const shelfThree = shelfGroup(page).locator("li", { hasText: "Shelf Three" });
    await shelfThree.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    await shelfThree.getByRole("button", { name: "Other series…" }).click();
    await page.waitForURL(/\/works\/\d+/);
    // The book's page opens at the top, not at the Releases page's offset.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.goBack();
    await page.waitForURL(/\/releases$/);
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toBeVisible();
    // The page has one row fewer than before, so allow for clamping.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before / 2);
  });

  test("adding a book further down the page keeps the scroll position", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 300 });
    await login(page);
    await page.goto("/releases");
    await page.getByRole("button", { name: "Expand all" }).click();

    const rows = shelfGroup(page).locator("li:not([data-settled])");
    await expect(rows).toHaveCount(3);
    const last = rows.last();
    await last.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(100);

    await last.getByRole("button", { name: "Library only" }).click();
    await expect(rows).toHaveCount(2);
    // Not "equal": the page is one row shorter, so the browser may clamp the offset. The bug
    // being fixed is a jump to 0.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    // The bulk-dismiss form keeps the scroll position too.
    const remaining = await rows.count();
    const target = rows.last();
    await target.getByRole("checkbox").check();
    await target.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await shelfGroup(page).getByRole("button", { name: "Dismiss 1 selected" }).click();
    await expect(rows).toHaveCount(remaining - 1);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  });
});
