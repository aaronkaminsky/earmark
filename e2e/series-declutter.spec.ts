import { expect, test } from "@playwright/test";
import { followSeries, openSection } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Fold Saga, a main series, two stories,
// a barely-read story (hidden) and a collection (Fold Collected, imported here).
const jsonl = '{"title":"Fold Collected / Fold Testauthor.","authors":["Testauthor, Fold."],"isbns":["9780000000356"],"series":["Fold Saga ; bk. 2.5."]}';

test("declutter: series menu, row menus, folding, dismissed and hidden lists, keep only", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // 1. Import, open the series, follow and match through the series menu and sections.
  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=fold");
  await page.click("table >> text=Fold Saga");
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("details#manage-series")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Rename…", exact: true })).not.toBeVisible();
  await page.locator('summary[aria-label="Series actions"]').click();
  await expect(page.getByRole("link", { name: "Rename…", exact: true })).toBeVisible();
  await page.locator('summary[aria-label="Series actions"]').click();
  await followSeries(page);
  await openSection(page, "Hardcover");
  await page.getByRole("button", { name: "Match now" }).click();
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const group = (name: RegExp) => table.locator("div.mb-4", { has: page.getByRole("heading", { name }) });
  const main = group(/Main series/);
  const stories = group(/Short stories & novellas/);
  const row = (scope: typeof table, title: string) =>
    scope.locator("tbody > tr").filter({ has: page.locator("td:nth-child(3)", { hasText: new RegExp(`^${title}`) }) });
  const menu = (scope: typeof table, title: string) => scope.getByLabel(`Actions for ${title}`);
  const openMenu = async (scope: typeof table, title: string) => {
    await menu(scope, title).click();
  };

  // 2. Add Fold Alpha as read from its menu.
  const alpha = row(stories, "Fold Alpha");
  await expect(alpha).toContainText("not in library");
  await openMenu(stories, "Fold Alpha");
  await alpha.getByLabel("Status for Fold Alpha").selectOption("read");
  await alpha.getByRole("button", { name: "Add Fold Alpha" }).click();
  await expect(alpha).toContainText("read");
  await expect(alpha.locator("details[data-row-menu]")).not.toHaveAttribute("open", /.*/);
  await expect(alpha.locator('a[href^="/works/"]').first()).toHaveText("Fold Alpha");

  // 3. Contents: Fold Alpha, Fold Beta and a typed story.
  const collected = row(stories, "Fold Collected");
  await openMenu(stories, "Fold Collected");
  await collected.getByRole("button", { name: /^Contents…/ }).click();
  const checklist = page.getByRole("dialog", { name: "What's in Fold Collected?" });
  await checklist.getByLabel(/Fold Alpha/).check();
  await checklist.getByLabel(/Fold Beta/).check();
  await checklist.getByLabel("New story title").fill("Fold Typed");
  await checklist.getByLabel("New story number").fill("1.6");
  await checklist.getByRole("button", { name: "Add", exact: true }).click();
  await expect(checklist.locator("label", { hasText: "Fold Typed" }).getByRole("checkbox")).toBeChecked();
  await checklist.getByRole("button", { name: "Save", exact: true }).click();
  await expect(checklist).toBeHidden();

  await expect(stories.getByRole("heading")).toContainText("3/3");
  await expect(row(stories, "Fold Typed")).toContainText("not in Hardcover's list");
  await expect(row(stories, "Fold Alpha").filter({ hasText: "also in Fold Collected" })).toHaveCount(1);
  await expect(row(stories, "Fold Alpha")).toHaveCount(1);

  // 4. Fold: Beta and Typed are nested, Alpha keeps its own row. Dismiss keeps the fold.
  const foldToggle = collected.getByRole("button", { name: /stor(y|ies)$/ });
  await expect(foldToggle).toHaveText("▾ 2 stories");
  await foldToggle.click();
  await expect(foldToggle).toHaveText("▸ 2 stories");
  await expect(row(stories, "Fold Beta")).toHaveCount(0);
  await expect(row(stories, "Fold Typed")).toHaveCount(0);
  await expect(row(stories, "Fold Alpha")).toHaveCount(1);

  await openMenu(main, "Fold One");
  await row(main, "Fold One").getByRole("button", { name: "Dismiss Fold One" }).click();
  await expect(row(main, "Fold One")).toHaveCount(0);
  await expect(foldToggle).toHaveText("▸ 2 stories");
  await foldToggle.click();
  await expect(foldToggle).toHaveText("▾ 2 stories");
  await expect(row(stories, "Fold Beta")).toHaveCount(1);
  await expect(row(stories, "Fold Typed")).toHaveCount(1);

  // 5. Keep only in Fold Collected on Fold Alpha: the read event needs the confirmation.
  const ownAlpha = () => row(stories, "Fold Alpha").filter({ hasText: "also in Fold Collected" });
  const openKeepOnly = async () => {
    await openMenu(ownAlpha(), "Fold Alpha");
    // The inner disclosure keeps its open state across the redirect, so toggle it only when closed.
    if (await ownAlpha().getByRole("button", { name: "Keep only in Fold Collected" }).isVisible()) return;
    await ownAlpha().locator("details:not([data-row-menu]) > summary", { hasText: "Keep only in Fold Collected" }).click();
  };
  await openKeepOnly();
  await ownAlpha().getByRole("button", { name: "Keep only in Fold Collected" }).click();
  await expect(page.getByText("Tick the confirmation to delete read history")).toBeVisible();
  await openKeepOnly();
  await ownAlpha().getByLabel(/read history/).check();
  await ownAlpha().getByRole("button", { name: "Keep only in Fold Collected" }).click();
  await expect(row(stories, "Fold Alpha")).toHaveCount(1);
  await expect(row(stories, "Fold Alpha")).toContainText("in Fold Collected");
  await expect(stories.locator('a[href^="/works/"]', { hasText: /^Fold Alpha$/ })).toHaveCount(0);

  // 6. Put back the dismissed Fold One.
  const dismissed = table.locator("details", { hasText: "Show 1 dismissed" });
  await dismissed.locator("summary").click();
  await dismissed.getByRole("button", { name: "Put back Fold One" }).click();
  await expect(row(main, "Fold One")).toContainText("not in library");
  await expect(table.getByText("Show 1 dismissed")).toHaveCount(0);

  // 7. Put back, then hide again, the few-readers Fold Faint.
  const hidden = table.locator("details", { hasText: "Show 1 hidden" });
  await hidden.locator("summary").click();
  await hidden.getByRole("button", { name: "Put back Fold Faint" }).click();
  await expect(row(stories, "Fold Faint")).toHaveCount(1);
  await openMenu(stories, "Fold Faint");
  await row(stories, "Fold Faint").getByRole("button", { name: "Hide Fold Faint again" }).click();
  await expect(row(stories, "Fold Faint")).toHaveCount(0);
  await expect(table.locator("details", { hasText: "Show 1 hidden" })).toContainText("Fold Faint");

  // 8. Searching to add a book reopens the Books edit.
  const booksEdit = page.locator('section[aria-labelledby="books-heading"] > details');
  // Fresh loads prove it: the section's open state is read once at mount, so a same-page submit would not.
  const seriesUrl = page.url().split(/[?#]/)[0];
  await page.goto(seriesUrl);
  await expect(booksEdit).not.toHaveAttribute("open", /.*/);
  await page.goto(`${seriesUrl}?addAuthor=Fold`);
  await expect(booksEdit).toHaveAttribute("open", /.*/);

  // 9. A 375px phone keeps titles readable, no horizontal scroll, and menus inside the viewport.
  await page.setViewportSize({ width: 375, height: 812 });
  const phoneRow = row(main, "Fold One");
  await expect(phoneRow).toHaveCount(1);
  const titleBox = await phoneRow.locator("td:nth-child(3)").boundingBox();
  expect(titleBox!.width).toBeGreaterThanOrEqual(150);
  await menu(main, "Fold One").scrollIntoViewIfNeeded();
  await menu(main, "Fold One").click();
  const panelBox = await phoneRow.locator("details[data-row-menu] > div").boundingBox();
  expect(panelBox!.x).toBeGreaterThanOrEqual(0);
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(375);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
