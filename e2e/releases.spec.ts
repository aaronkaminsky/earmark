import { expect, test } from "@playwright/test";

const jsonl = [
  '{"title":"Dune / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 1."]}',
  '{"title":"Dune Messiah / Frank Herbert.","authors":["Herbert, Frank."],"isbns":[],"series":["Dune chronicles ; bk. 2."]}',
].join("\n");

test("follow → check → inbox → add → want-to-read", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/import");
  await page.fill('textarea[name="jsonl"]', jsonl);
  await page.click("text=Stage import");
  await page.waitForURL(/\/import\/\d+/);
  await page.goBack();
  await page.click("text=Process");
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=dune");
  await page.click("table >> text=Dune Chronicles");
  await page.click("button:has-text('Follow')");
  await expect(page.locator("select[name=status]")).toHaveValue("active");

  await page.goto("/releases");
  await page.click("button:has-text('Check for new releases')");
  const row = page.locator("li", { hasText: "God Emperor of Dune" });
  await expect(row).toContainText("new");
  await row.locator("button", { hasText: "Add" }).click();
  await expect(page.locator("li", { hasText: "God Emperor of Dune" })).toContainText("added");

  await page.goto("/?q=god emperor");
  await expect(page.locator("table")).toContainText("God Emperor of Dune");
  await expect(page.locator("table")).toContainText("want_to_read");

  await page.goto("/follows");
  await expect(page.locator("li", { hasText: "Dune Chronicles" })).toBeVisible();
});
