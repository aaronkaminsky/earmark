import { expect, test, type Page } from "@playwright/test";

// "Kindcheck Testauthor", "Kindcheck Saga" and the two titles below are reserved for this spec so
// other specs sharing the e2e database don't collide. The series segment has no bk./vol./no., so
// both links have a null position; the titles match up to the colon, so they pair as duplicates.
const jsonl = [
  '{"title":"Kindcheck Saga / Kindcheck Testauthor.","authors":["Testauthor, Kindcheck."],"isbns":[],"series":["Kindcheck Saga."]}',
  '{"title":"Kindcheck Saga: Sidestep, Vol. 1 / Kindcheck Testauthor.","authors":["Testauthor, Kindcheck."],"isbns":[],"series":["Kindcheck Saga."]}',
].join("\n");

const MAIN = "Kindcheck Saga";
const SIDE = "Kindcheck Saga: Sidestep, Vol. 1";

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

test.use({ viewport: { width: 1280, height: 800 } });

test("a side story is split from its main book, kinded, and leaves the no-position list", async ({ page }) => {
  await login(page);
  await seed(page);

  const dupes = page.locator("details", { hasText: "Possible duplicates" }).first();
  // Processing the batch may still be running when the redirect lands, so reload until the pair shows.
  await expect(async () => {
    await page.goto("/tidy");
    await expect(dupes.getByRole("link", { name: SIDE, exact: true })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  const group = dupes.locator("li", { has: page.getByRole("link", { name: SIDE, exact: true }) });
  await expect(group.getByRole("link", { name: MAIN, exact: true })).toBeVisible();

  // Compare opens the merge preview, on screen, with both books in it. Nothing is merged.
  await group.getByRole("link", { name: /^Compare / }).click();
  const preview = page.getByRole("region", { name: "Merge preview" });
  await expect(page.getByRole("region", { name: "Library maintenance" }).getByRole("heading", { name: "Library maintenance" })).toBeInViewport();
  await expect(preview.getByRole("group", { name: "This book" }).getByRole("heading")).toContainText(MAIN);
  await expect(preview.getByRole("group", { name: "Other book" }).getByRole("heading")).toContainText("Kindcheck Saga");
  await expect(preview.locator("mark").filter({ hasText: "Sidestep" }).first()).toBeVisible();
  await page.goBack();
  await expect(dupes.getByRole("link", { name: SIDE, exact: true })).toBeVisible();

  await group.locator("div", { has: page.getByRole("link", { name: SIDE, exact: true }) })
    .getByRole("button", { name: "Not a duplicate" }).first().click();
  await expect(dupes.getByRole("link", { name: SIDE, exact: true })).toHaveCount(0);
  await expect(dupes.getByRole("link", { name: MAIN, exact: true })).toHaveCount(0);

  const noPosition = page.locator("details", { hasText: "Series links with no position" }).last();
  await noPosition.locator("summary").click();
  await expect(noPosition.locator("li", { hasText: SIDE })).toBeVisible();

  await page.goto("/series");
  await page.getByRole("link", { name: "Kindcheck Saga", exact: true }).first().click();
  await page.waitForURL(/\/series\/\d+/);

  const books = page.locator("section", { has: page.getByRole("heading", { name: "Books", exact: true }) });
  await books.getByText("Edit", { exact: true }).click();
  await books.getByLabel(`Kind of ${SIDE}`, { exact: true }).selectOption({ label: "Side story" });
  await books.getByRole("button", { name: `Set kind of ${SIDE}` }).click();
  await expect(books.getByRole("heading", { name: "Side stories" }).first()).toBeVisible();

  await page.goto("/tidy");
  const list = page.locator("details", { hasText: "Series links with no position" }).last();
  await list.locator("summary").click();
  await expect(list.locator("li", { hasText: MAIN }).first()).toBeVisible();
  await expect(list.locator("li", { hasText: "Sidestep" })).toHaveCount(0);
});
