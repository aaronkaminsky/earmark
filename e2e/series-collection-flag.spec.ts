import { expect, test } from "@playwright/test";
import { openSection } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Flag Saga, a main series, a story and an
// owned book (Flag Vault, imported here) that Hardcover does not flag as a collection.
const jsonl = '{"title":"Flag Vault / Flag Testauthor.","authors":["Testauthor, Flag."],"isbns":["9780000000363"],"series":["Flag Saga ; bk. 2.5."]}';

test("Treat as a collection: Contents appears and nests a story; Not a collection puts it back", async ({ page }) => {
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

  await page.goto("/?q=flag");
  await page.click("table >> text=Flag Saga");
  await page.waitForURL(/\/series\/\d+/);
  await openSection(page, "Hardcover");
  await page.getByRole("button", { name: "Match now" }).click();
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const stories = table.locator("div.mb-4", { has: page.getByRole("heading", { name: /Short stories & novellas/ }) });
  const row = (title: string) => stories.locator("tbody > tr").filter({ has: page.locator("td:nth-child(3)", { hasText: new RegExp(`^${title}`) }) });
  const vault = row("Flag Vault");
  const menu = vault.getByLabel("Actions for Flag Vault");
  const contents = vault.getByRole("button", { name: /^Contents…/ });
  const dialog = page.getByRole("dialog", { name: "What's in Flag Vault?" });
  await expect(row("Flag Tale")).toContainText("not in library");

  await menu.click();
  await expect(contents).toHaveCount(0);
  await expect(vault.getByRole("button", { name: "Not a collection" })).toHaveCount(0);
  await vault.getByRole("button", { name: "Treat as a collection" }).click();

  await expect(vault).toContainText("collection");
  await menu.click();
  await expect(contents).toHaveText("Contents… (0)");
  await expect(vault.getByRole("button", { name: "Treat as a collection" })).toHaveCount(0);
  await contents.click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Flag Tale/).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(row("Flag Tale")).toContainText("in Flag Vault");
  await expect(stories.locator("tbody > tr").locator("td:nth-child(3)")).toHaveText([/^Flag Vault/, /^Flag Tale/]);

  await menu.click();
  await vault.getByRole("button", { name: "Not a collection" }).click();
  await expect(row("Flag Tale")).toContainText("not in library");
  await expect(stories.locator("tbody > tr").locator("td:nth-child(3)")).toHaveText([/^Flag Tale/, /^Flag Vault/]);
  await menu.click();
  await expect(contents).toHaveCount(0);
  await expect(vault.getByRole("button", { name: "Treat as a collection" })).toBeVisible();

  // Turning it back on restores the saved tick.
  await vault.getByRole("button", { name: "Treat as a collection" }).click();
  await expect(row("Flag Tale")).toContainText("in Flag Vault");
  await menu.click();
  await expect(contents).toHaveText("Contents… (1)");
});
