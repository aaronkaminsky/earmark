import { expect, test } from "@playwright/test";

// Reserved fixture books (app/providers/fixture.server.ts): Maint Original, Maint Copy, Maint Omnibus.
// Imported rows land as "read" with one read event each.
const jsonl = [
  '{"title":"Maint Original / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
  '{"title":"Maint Copy / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
  '{"title":"Maint Omnibus / Maint Testauthor.","authors":["Testauthor, Maint."],"isbns":[],"series":[]}',
].join("\n");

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
  const remove = maintenance().getByRole("button", { name: "Remove", exact: true });
  await expect(remove).toBeDisabled();
  await maintenance().getByLabel("I understand this book's read history will be deleted").check();
  await expect(remove).toBeEnabled();
  await remove.click();
  await page.waitForURL(/\?removed=/);
  await expect(page.getByRole("status")).toContainText('Removed "Maint Omnibus"');
  expect((await page.goto(omnibusUrl))?.status()).toBe(404);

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
  await maintenance().getByLabel("Search your library by title or author").fill("Maint Original");
  await maintenance().getByRole("button", { name: "Search" }).click();
  await maintenance().getByRole("link", { name: "Maint Original" }).click();
  await page.waitForURL(/mergeWith=\d+/);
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
  await maintenance().getByRole("button", { name: "Confirm merge" }).click();

  await page.waitForURL(new RegExp(`${new URL(originalUrl).pathname}\\?merged=`));
  await expect(page.getByRole("status")).toContainText('Merged "Maint Copy" into this book.');
  await expect(page.locator("main").getByRole("button", { name: "Read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("main").getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");
  expect((await page.goto(copyUrl))?.status()).toBe(404);
});
