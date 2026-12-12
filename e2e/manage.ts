import { expect, type Page } from "@playwright/test";

// Follow from the title row, then wait for the status line to confirm it.
export async function followSeries(page: Page) {
  await page.getByRole("button", { name: "Follow", exact: true }).click();
  await expect(page.locator("p", { hasText: /^Following/ })).toBeVisible();
}

// Open the title-row "Series actions" menu if needed, then click an item by its exact name.
export async function seriesAction(page: Page, name: string) {
  const menu = page.locator("details[data-row-menu]", { has: page.locator('summary[aria-label="Series actions"]') });
  if (!(await menu.evaluate((d: HTMLDetailsElement) => d.open))) await menu.locator("summary").click();
  await menu.getByRole("button", { name, exact: true }).or(menu.getByRole("link", { name, exact: true })).click();
}

// Open a section's quiet Edit control if its details isn't already open.
export async function openSection(page: Page, heading: "Hardcover" | "Books") {
  const details = page.locator(`section[aria-labelledby="${heading.toLowerCase()}-heading"] > details`);
  if (!(await details.evaluate((d: HTMLDetailsElement) => d.open))) await details.locator(`summary[aria-label="Edit ${heading}"]`).click();
}
