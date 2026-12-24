import { expect, test } from "@playwright/test";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"Dune Messiah / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":[]}',
].join("\n");

test("login → import → process → add → search → series next-up", async ({ page }) => {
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
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) })
    .getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);
  await expect(page.locator("h1")).toContainText("Batch #");

  await page.goto("/add?q=dune");
  const row = page.locator("li", { hasText: "Children of Dune" });
  await row.locator("select").selectOption("want_to_read");
  await row.locator("button", { hasText: "Add" }).click();
  await page.waitForURL(/\/works\/\d+/);

  await page.goto("/?q=dune");
  await expect(page.locator("table")).toContainText("Dune Messiah");

  await page.click("table >> text=Dune Chronicles");
  await expect(page.locator("body")).toContainText("Read up to: Dune Messiah");
  await expect(page.locator("body")).toContainText("Next up: Children of Dune");
});
