import { expect, test } from "@playwright/test";

test("a new book gets its plot by itself, and an edited plot stays", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/add?q=Plot+Keeper");
  await page.getByRole("button", { name: "Add", exact: true }).first().click();
  await page.waitForURL(/\/works\/\d+/);

  // No reload: the page checks back while the lookup runs.
  const about = page.getByRole("region", { name: "Plot" });
  await expect(about).toContainText("A librarian finds that the plots of the books in her care are going missing");
  await expect(about).toContainText("Every book has one.");
  await expect(about).toContainText("Mystery");
  await expect(page.getByRole("region", { name: "About this book" }).getByText("212", { exact: true })).toBeVisible();
  await expect(page.getByText("4.2 of 5")).toBeVisible();

  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Plot" }).fill("My own words about it.");
  await page.getByRole("textbox", { name: "Plot" }).press("Tab");
  await expect(page.getByText("Plot saved")).toBeVisible();
  await page.getByRole("link", { name: "Done", exact: true }).click();
  await expect(about).toContainText("My own words about it.");
  await page.reload();
  await expect(about).toContainText("My own words about it.");
});
