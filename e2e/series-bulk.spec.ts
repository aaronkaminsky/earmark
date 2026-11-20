import { expect, test } from "@playwright/test";
import { openManage } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Bulk Saga, a main series (One, Two, Three)
// and two stories; Bulk Three is the imported book.
const jsonl = '{"title":"Bulk Three / Bulk Testauthor.","authors":["Testauthor, Bulk."],"isbns":["9780000000370"],"series":["Bulk Saga ; bk. 3."]}';

test("bulk: quick links, status change, add all missing, mark read up to here", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=bulk");
  await page.click("table >> text=Bulk Saga");
  await page.waitForURL(/\/series\/\d+/);
  await openManage(page);
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await openManage(page);
  await page.getByRole("button", { name: "Match now" }).click();
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const group = (name: RegExp) => table.locator("div.mb-4", { has: page.getByRole("heading", { name }) });
  const main = group(/Main series/);
  const stories = group(/Short stories & novellas/);
  const row = (scope: typeof table, title: string) =>
    scope.locator("tbody > tr").filter({ has: page.locator("td:nth-child(2)", { hasText: new RegExp(`^${title}`) }) });
  const status = (scope: typeof table, title: string) => row(scope, title).locator("td:nth-child(3)");
  const openMenu = async (scope: typeof table, title: string) => {
    await scope.getByLabel(`Actions for ${title}`).click();
  };

  // 1. Quick links.
  await expect(page.getByRole("link", { name: "Wikipedia" })).toHaveAttribute("href", "https://en.wikipedia.org/w/index.php?search=Bulk%20Saga");
  await expect(page.getByRole("link", { name: "Reading order" })).toHaveAttribute("href", "https://www.google.com/search?q=Bulk%20Saga%20reading%20order");

  // 2. Status change from the row menu.
  const three = row(main, "Bulk Three");
  await openMenu(main, "Bulk Three");
  await three.getByLabel("Change status of Bulk Three").selectOption("in_progress");
  await three.getByRole("button", { name: "Save status of Bulk Three" }).click();
  await expect(status(main, "Bulk Three")).toHaveText(/^✓\s*in progress$/);
  await expect(three.locator("details[data-row-menu]")).not.toHaveAttribute("open", /.*/);

  // 3. Add all missing in the main group.
  const mainHeading = main.getByRole("heading");
  await mainHeading.locator("summary", { hasText: "Add all 2 missing…" }).click();
  const addAll = mainHeading.locator("details");
  await expect(addAll.locator("li")).toHaveText(["Bulk One", "Bulk Two"]);
  await addAll.getByLabel(/^Status for all missing in /).selectOption("want_to_read");
  await addAll.getByRole("button", { name: "Add 2", exact: true }).click();
  await expect(status(main, "Bulk One")).toHaveText(/^✓\s*want to read$/);
  await expect(status(main, "Bulk Two")).toHaveText(/^✓\s*want to read$/);
  await expect(mainHeading).not.toContainText("Add all");

  // 4. Mark read up to here on Bulk Two lists One and Two, not Three.
  await openMenu(main, "Bulk Two");
  const two = row(main, "Bulk Two");
  const markRead = two.locator("details:not([data-row-menu])", { hasText: "Mark read up to here…" });
  await markRead.locator("summary").click();
  await expect(markRead.locator("li")).toHaveText(["Bulk One", "Bulk Two"]);
  await markRead.getByRole("button", { name: "Mark 2 read" }).click();
  await expect(status(main, "Bulk One")).toHaveText(/^✓\s*read$/);
  await expect(status(main, "Bulk Two")).toHaveText(/^✓\s*read$/);
  await expect(status(main, "Bulk Three")).toHaveText(/^✓\s*in progress$/);

  // 5. Add all in the stories group.
  const storiesHeading = stories.getByRole("heading");
  await storiesHeading.locator("summary", { hasText: "Add all 2 missing…" }).click();
  const storiesAdd = storiesHeading.locator("details");
  await expect(storiesAdd.locator("li")).toHaveText(["Bulk Tale A", "Bulk Tale B"]);
  await storiesAdd.getByLabel(/^Status for all missing in /).selectOption("read");
  await storiesAdd.getByRole("button", { name: "Add 2", exact: true }).click();
  await expect(status(stories, "Bulk Tale A")).toHaveText(/^✓\s*read$/);
  await expect(status(stories, "Bulk Tale B")).toHaveText(/^✓\s*read$/);
});
