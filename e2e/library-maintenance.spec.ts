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

  // Remove: read history makes the checkbox mandatory.
  const omnibusUrl = await openWork("Maint Omnibus");
  await maintenance().getByText("Remove from library…").click();
  const remove = maintenance().getByRole("button", { name: "Remove", exact: true });
  await expect(remove).toBeDisabled();
  await maintenance().getByLabel("I understand this book's read history will be deleted").check();
  await expect(remove).toBeEnabled();
  await remove.click();
  await page.waitForURL(/\?removed=/);
  await expect(page.getByRole("status")).toContainText('Removed "Maint Omnibus"');
  expect((await page.goto(omnibusUrl))?.status()).toBe(404);

  // Set up the merge: Original drops to want-to-read, Copy (read) gets a rating of 4.
  const saveStatus = async () => {
    const statusForm = page.locator("form", { has: page.locator('select[name="status"]') });
    await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/works/")),
      statusForm.getByRole("button", { name: "Save" }).click(),
    ]);
  };
  const originalUrl = await openWork("Maint Original");
  await page.locator('select[name="status"]').selectOption("want_to_read");
  await saveStatus();
  const copyUrl = await openWork("Maint Copy");
  await page.locator('input[name="rating"]').fill("4");
  await saveStatus();

  // Merge Copy into Original. Original has the lower id, so "Keep the other book" is the default;
  // toggle to "Keep this book" first to prove the preview and the posted keepId follow the radio.
  await maintenance().getByText("Merge into another book…").click();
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
  await expect(page.locator('select[name="status"]')).toHaveValue("read");
  await expect(page.locator('input[name="rating"]')).toHaveValue("4");
  expect((await page.goto(copyUrl))?.status()).toBe(404);
});
