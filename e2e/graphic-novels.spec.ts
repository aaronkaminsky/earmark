import { expect, test, type Page } from "@playwright/test";

// Titles, a person and a series reserved for this spec, which shares its database with the others.
async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

async function addByHand(page: Page, title: string, type: string) {
  await page.goto("/add");
  await page.getByText("Can't find it? Add it by hand").click();
  const form = page.getByRole("form", { name: "Add a book by hand" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Authors").fill("Panelmaker Testauthor");
  await form.getByLabel("Year").fill("2001");
  await form.getByLabel("Type").selectOption({ label: type });
  await form.getByRole("button", { name: "Add book" }).click();
  await page.waitForURL(/\/works\/\d+/);
}

test("a likely graphic novel is asked about, sorted, undone, and then found by type", async ({ page }) => {
  await login(page);
  await addByHand(page, "Panelwork One", "Graphic novel");
  await addByHand(page, "Panelwork Two", "Book");
  await page.goto("/tidy");
  const box = page.getByRole("checkbox", { name: "Panelwork Two" });
  await expect(box).not.toBeChecked();
  await box.check();
  await page.getByRole("button", { name: /^Make \d+ books? / }).click();
  await expect(page.getByText(/marked as (a )?graphic novels?/)).toBeVisible();
  await expect(box).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(box).toBeVisible();
  await page.getByRole("button", { name: /^Make \d+ books? / }).click();
  await expect(box).toHaveCount(0);

  await page.goto("/library?q=Panelwork");
  await page.getByLabel("Type").selectOption({ label: "Graphic novel" });
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("link", { name: "Panelwork Two", exact: true })).toBeVisible();
  await page.getByLabel("Type").selectOption({ label: "Book" });
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(/type=book/);
  await expect(page.getByRole("link", { name: /Panelwork/ })).toHaveCount(0);
});

test("a series' type follows its books until it is set by hand", async ({ page }) => {
  await login(page);
  await addByHand(page, "Panelline One", "Graphic novel");
  await addByHand(page, "Panelline Two", "Book");
  await page.goto("/series/new?name=Panelline&author=Panelline");
  await page.getByRole("button", { name: "Create series" }).click();
  await page.waitForURL(/\/series\/\d+/);
  const type = page.getByLabel("Type", { exact: true });
  await expect(type.locator("option:checked")).toHaveText("Automatic (Mixed)");
  await type.selectOption({ label: "Book" });
  await expect(async () => {
    await page.goto("/series?q=Panelline&type=book");
    await expect(page.getByRole("link", { name: "Panelline", exact: true })).toBeVisible({ timeout: 500 });
  }).toPass();
  await page.getByRole("link", { name: "Panelline", exact: true }).click();
  await expect(type.locator("option:checked")).toHaveText("Book");
  await type.selectOption({ label: "Automatic (Mixed)" });
  await expect(async () => {
    await page.goto("/series?q=Panelline&type=mixed");
    await expect(page.getByRole("link", { name: "Panelline", exact: true })).toBeVisible({ timeout: 500 });
  }).toPass();
});
