import { expect, test } from "@playwright/test";

test("books added from a backlist are offered their series", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', '{"title":"Suggest One / Suggest Testauthor.","authors":["Testauthor, Suggest."],"isbns":[],"series":[]}');
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  const batchId = page.url().match(/\/import\/(\d+)/)![1];
  await page.goBack();
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/creators?q=Suggest");
  await page.getByRole("link", { name: "Suggest Testauthor", exact: true }).click();
  await page.waitForURL(/\/creators\/\d+/);
  await page.click("button:has-text('Find their backlist')");
  await page.getByLabel("Select all 2 by Suggest Testauthor").check();
  await page.getByRole("button", { name: "Add 2 selected as want to read" }).click();

  // Suggest Two is in two series, so it has a menu; Suggest Alone is in none, so it isn't offered.
  const box = page.getByRole("region", { name: "Series suggestions" });
  await expect(box.getByRole("listitem")).toHaveCount(2);
  await expect(box).not.toContainText("Suggest Alone");
  await box.getByLabel("Series for Suggest Two").selectOption({ label: "Suggest Saga #2 (new series)" });
  await box.getByLabel("Select all 2 suggestions").check();
  await box.getByRole("button", { name: "Add 2 selected to their series" }).click();

  await expect(box.getByRole("listitem")).toHaveCount(0);
  await expect(box).toContainText("Hardcover lists no series for the 1 book left.");
  await expect(page.locator("li", { hasText: "Suggest Two" })).toContainText("Suggest Saga");

  await page.goto("/series");
  await page.click("table >> text=Suggest Saga");
  await expect(page.locator("h1")).toContainText("Suggest Saga");
  await expect(page.getByRole("link", { name: "Suggest Two", exact: true })).toBeVisible();
});
