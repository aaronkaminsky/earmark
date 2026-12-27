import { expect, test, type Page } from "@playwright/test";

// A title/author/series reserved for this spec so other specs sharing the e2e database don't
// collide. The series segment has no bk./vol./no., so its link has a null position (a data gap).
const jsonl = '{"title":"Tidygap One / Tidygap Testauthor.","authors":["Testauthor, Tidygap."],"isbns":[],"series":["Tidygap Saga."]}';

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

async function badgeCount(link: ReturnType<Page["locator"]>): Promise<number> {
  const text = (await link.innerText()).replace(/\D+/g, " ").trim();
  return Number(text);
}

test.describe("desktop", () => {
  // Short viewport so the page must scroll to reach the item, whatever other specs left in the DB.
  test.use({ viewport: { width: 1280, height: 300 } });

  test("the sidebar count leads to Tidy up and Ignore keeps the list open", async ({ page }) => {
    await login(page);
    await seed(page);
    await page.goto("/library");

    const tidyLink = page.locator("nav[aria-label=Main]").getByRole("link", { name: /Tidy up/ });
    await tidyLink.click();
    await page.waitForURL("/tidy");

    const before = await badgeCount(tidyLink);

    const list = page.locator("details", { hasText: "Series links with no position" }).last();
    await list.locator("summary").click();
    await expect(list).toHaveAttribute("open", "");

    const item = list.locator("li", { hasText: "Tidygap One" });
    await expect(item).toBeVisible();
    await item.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => window.scrollY);
    expect(scrollBefore).toBeGreaterThan(100);

    await item.getByRole("button", { name: "Ignore" }).click();

    const line = list.locator("li[data-settled]");
    await expect(line).toContainText('Ignored the missing number of "Tidygap One" in "Tidygap Saga"');
    await expect(list.locator("li:not([data-settled])", { hasText: "Tidygap One" })).toHaveCount(0);
    await expect(list).toHaveAttribute("open", "");
    const scrollAfter = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(50);
    await expect.poll(() => badgeCount(tidyLink)).toBe(before - 1);

    // Undone from its line, it is back without leaving the page; ignored again, the line goes with the page.
    await line.getByRole("button", { name: /^Undo: / }).click();
    await expect(item.getByRole("button", { name: "Ignore" })).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect.poll(() => badgeCount(tidyLink)).toBe(before);
    await item.getByRole("button", { name: "Ignore" }).click();
    await expect(line).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: /^Data gaps/ })).toBeVisible();
    await expect(list.getByText("Tidygap One")).toHaveCount(0);
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 412, height: 800 } });

  test("a phone reaches Tidy up from the tab bar", async ({ page }) => {
    await login(page);
    await page.locator("nav[aria-label=Tabs]").getByRole("link", { name: /Tidy up/ }).click();
    await page.waitForURL("/tidy");
    for (const name of ["Possible duplicates", "New releases", "Suggested follows", "Data gaps"]) {
      await expect(page.getByRole("heading", { name: new RegExp(`^${name}`) })).toBeVisible();
    }
  });
});
