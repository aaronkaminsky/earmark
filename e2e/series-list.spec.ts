import { expect, test, type Page } from "@playwright/test";

// A title/author/series reserved for this spec so other specs sharing the e2e database don't collide.
const jsonl = '{"title":"Rowmenu One / Rowmenu Testauthor.","authors":["Testauthor, Rowmenu."],"isbns":[],"series":["Rowmenu Saga ; bk. 1."]}';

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

test("the row menu archives and resumes a followed series", async ({ page }) => {
  await login(page);
  await seed(page);
  await page.goto("/series?q=Rowmenu");

  const row = page.locator("tr", { has: page.getByRole("link", { name: "Rowmenu Saga", exact: true }) });
  const status = row.locator("td").nth(3);
  await expect(row).toHaveCount(1);

  // Click one menu action; the menu may be left open or closed by the previous action.
  async function act(name: string) {
    const button = row.getByRole("button", { name, exact: true });
    if (!(await button.isVisible())) await row.locator("summary").click();
    await button.click();
  }

  // The DB is shared across runs, so start from whatever state the series is in.
  await expect(status).toHaveText(/not followed|active|archived/);
  if (/not followed/.test(await status.innerText())) {
    await act("Follow");
    await expect(page).toHaveURL("/series?q=Rowmenu");
    await expect(status).toContainText("active");
  }
  await expect(status).toHaveText(/not followed|active|archived/);
  if ((await status.innerText()).includes("active")) {
    await act("Archive");
    await expect(status).toContainText("archived");
  }
  await act("Resume watching");
  await expect(status).toContainText("active");
  await expect(page).toHaveURL("/series?q=Rowmenu");

  // Under a filter that drops it, the row leaves a line where it was, until the filter changes.
  await page.goto("/series?q=Rowmenu&follow=active");
  await act("Archive");
  const line = page.locator("tr[data-settled]");
  await expect(line).toContainText('Archived "Rowmenu Saga"');
  await expect(line.getByRole("link", { name: "Open" })).toHaveAttribute("href", /^\/series\/\d+$/);
  await expect(page.getByText("No series found.")).toHaveCount(0);
  await line.getByRole("button", { name: /^Undo: / }).click();
  await expect(status).toContainText("active");
  await expect(line).toHaveCount(0);
  await act("Archive");
  await expect(line).toBeVisible();
  await page.getByLabel("Filter by follow status").selectOption("none");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("No series found.")).toBeVisible();
  await expect(line).toHaveCount(0);
});

test("/follows lands on the Followed series filter", async ({ page }) => {
  await login(page);
  await page.goto("/follows");
  await expect(page).toHaveURL("/series?follow=active");
});
