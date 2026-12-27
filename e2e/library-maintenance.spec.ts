import { expect, test, type Page } from "@playwright/test";

// Reserved fixture books (app/providers/fixture.server.ts): Maint Original, Maint Copy, Maint Omnibus.
// Imported rows land as "read" with one read event each.
const jsonl = [
  '{"title":"Maint Original / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
  '{"title":"Maint Copy / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
  '{"title":"Maint Omnibus / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
].join("\n");

/** The message that floats over the page. */
const toast = (page: Page) => page.locator("div.fixed[aria-live=polite]");
/** How many the sidebar offers to undo. Specs that ran earlier may have left some. */
const waiting = async (page: Page) => {
  const link = page.getByRole("link", { name: /^Undo \(/ });
  return (await link.count()) ? Number((await link.innerText()).match(/\d+/)![0]) : 0;
};

test("remove a mistaken book, then merge a duplicate through search and preview", async ({ page }) => {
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

  const openWork = async (title: string) => {
    await page.goto(`/?q=${encodeURIComponent(title)}`);
    await page.click(`table >> text=${title}`);
    await page.waitForURL(/\/works\/\d+$/);
    return page.url();
  };
  const maintenance = () => page.getByRole("region", { name: "Library maintenance" });
  // The ⋯ menu's links open the maintenance region with the chosen action already expanded.
  const openAction = async (label: string) => {
    await page.getByLabel("Book actions").click();
    await page.getByRole("link", { name: label }).click();
    await expect(maintenance()).toBeVisible();
  };

  // Remove: read history makes the checkbox mandatory.
  const omnibusUrl = await openWork("Maint Omnibus");
  await openAction("Remove from library…");
  const already = await waiting(page);
  const remove = maintenance().getByRole("button", { name: "Remove", exact: true });
  await expect(remove).toBeDisabled();
  await maintenance().getByLabel("I understand this book's read history will be deleted").check();
  await expect(remove).toBeEnabled();
  await remove.click();
  await page.waitForURL(/\/library$/);
  await expect(toast(page)).toContainText('Removed "Maint Omnibus"');
  expect((await page.goto(omnibusUrl))?.status()).toBe(404);

  // The message has gone with the reload, but the sidebar still offers it, and it leads back to the book.
  await page.goto("/series");
  await expect(toast(page)).toBeEmpty();
  await page.getByRole("link", { name: `Undo (${already + 1})` }).click();
  await page.getByRole("button", { name: 'Undo: Removed "Maint Omnibus"' }).click();
  await page.waitForURL(omnibusUrl);
  await expect(toast(page)).toContainText('Undone: Removed "Maint Omnibus"');
  await expect(page.locator("main").getByRole("button", { name: "Read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("link", { name: `Undo (${already + 1})` })).toHaveCount(0);

  // Set up the merge: Original drops to want-to-read, Copy (read) gets a rating of 4.
  // Status and rating save in place; wait for the save itself, not just the pressed state.
  const save = (button: ReturnType<typeof page.getByRole>) => Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/works/")),
    button.click(),
  ]);
  const originalUrl = await openWork("Maint Original");
  await save(page.locator("main").getByRole("button", { name: "Want to read", exact: true }));
  const copyUrl = await openWork("Maint Copy");
  await save(page.locator("main").getByRole("button", { name: "4 stars" }));

  // Merge Copy into Original. Original has the lower id, so "Keep the other book" is the default;
  // toggle to "Keep this book" first to prove the preview and the posted keepId follow the radio.
  await openAction("Merge into another book…");
  await maintenance().getByLabel("Search your library by title or author").fill("testauth orig");
  await maintenance().getByRole("button", { name: "Search" }).click();
  await maintenance().getByRole("link", { name: "Maint Original" }).click();
  await page.waitForURL(/mergeWith=\d+/);
  await expect(maintenance().getByRole("group", { name: "This book" }).locator("mark")).toHaveText("Copy");
  await expect(maintenance().getByRole("group", { name: "Other book" }).locator("mark")).toHaveText("Original");
  const workId = (url: string) => url.match(/\/works\/(\d+)/)![1];
  const combined = maintenance().getByRole("group", { name: "Combined result" });
  const keepId = maintenance().locator('input[name="keepId"]');
  await maintenance().getByLabel(/Keep this book/).check();
  await expect(combined).toContainText("Title: Maint Copy");
  await expect(keepId).toHaveValue(workId(copyUrl));
  await maintenance().getByLabel(/Keep the other book/).check();
  await expect(combined).toContainText("Title: Maint Original");
  await expect(keepId).toHaveValue(workId(originalUrl));
  await expect(combined).toContainText("Status: Read");
  await expect(combined).toContainText("Rating: 4");
  await expect(combined).toContainText("(from this book)");
  await maintenance().getByRole("button", { name: "Confirm merge" }).click();

  await page.waitForURL(originalUrl);
  await expect(toast(page)).toContainText('Merged "Maint Copy" into "Maint Original"');
  await expect(page.locator("main").getByRole("button", { name: "Read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("main").getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");

  // Undo from the message takes the merge apart: the copy opens, and the kept book is as it was.
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await page.waitForURL(copyUrl);
  await expect(page.locator("main").getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");
  await page.goto(originalUrl);
  await expect(page.locator("main").getByRole("button", { name: "Want to read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("main").getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "false");
});

test("on a phone, Undo sits in the top bar and its page fits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
  await page.goto("/library?q=Maint+Omnibus");
  await page.locator("main").getByRole("link", { name: "Maint Omnibus" }).first().click();
  await page.waitForURL(/\/works\/\d+$/);
  const url = page.url();
  await page.goto(`${url}?manage=remove`);
  await page.getByLabel("I understand this book's read history will be deleted").check();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.waitForURL(/\/library$/);
  await page.getByRole("link", { name: /^Undo \(/ }).click();
  await expect(page.getByRole("heading", { name: "Undo" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "test-results/undo-phone.png" });
  await page.getByRole("button", { name: 'Undo: Removed "Maint Omnibus"' }).click();
  await page.waitForURL(url);
});
