import { expect, test } from "@playwright/test";

test("backlist rows get their plots by themselves, a tick survives it, and adding carries the plot over", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/add?q=Row+One");
  await page.getByRole("button", { name: "Add", exact: true }).first().click();
  await page.waitForURL(/\/works\/\d+/);
  await page.getByRole("link", { name: "Row Testauthor" }).first().click();
  await page.waitForURL(/\/creators\/\d+/);
  await page.getByRole("button", { name: "Find their backlist" }).click();

  const two = page.locator("li", { hasText: "Row Two", has: page.getByRole("checkbox") });
  const three = page.locator("li", { hasText: "Row Three" });
  await three.getByRole("checkbox").check();
  await expect(two).toContainText("A cartographer walks the edge of the map");
  await expect(two).toContainText("Adventure");
  await expect(three.getByRole("checkbox")).toBeChecked();
  await expect(three.getByRole("link", { name: /^Look up Row Three/ })).toBeVisible();
  await expect(three.getByRole("button", { name: /about Row Three/ })).toHaveCount(0);

  const plot = two.locator("p");
  const short = (await plot.boundingBox())!.height;
  await two.getByRole("button", { name: "More about Row Two" }).click();
  expect((await plot.boundingBox())!.height).toBeGreaterThan(short);
  await expect(two.getByRole("button", { name: "Less about Row Two" })).toBeVisible();

  await two.getByRole("button", { name: "Add", exact: true }).click();
  await expect(two).toHaveCount(0);
  await page.getByRole("link", { name: "Row Two" }).first().click();
  await expect(page.getByRole("region", { name: "About this book" })).toContainText("A cartographer walks the edge of the map");
});
