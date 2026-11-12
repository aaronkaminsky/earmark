import type { Page } from "@playwright/test";

export async function openManage(page: Page) {
  const panel = page.locator("details#manage-series");
  if (!(await panel.evaluate((d: HTMLDetailsElement) => d.open))) await page.getByText("Manage series").click();
}
