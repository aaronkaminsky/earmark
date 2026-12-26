import { expect, test } from "@playwright/test";

// Runs after movies-tv.spec.ts, which adds Night Ferry and Harbor Lights.
test("the switch covers every page, is remembered, and points to what it leaves out", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
  const bar = page.locator("aside");
  const choose = (name: string) => bar.getByRole("button", { name, exact: true });
  await expect(choose("Both")).toHaveAttribute("aria-pressed", "true");

  await page.goto("/library?q=ferry");
  const ferry = page.locator("table").getByRole("link", { name: "Night Ferry", exact: true });
  await expect(ferry).toBeVisible();
  await choose("Books").click();
  await expect(choose("Books")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL("/library?q=ferry");
  await expect(ferry).toHaveCount(0);
  await expect(page.getByText(/1 in Movies & TV\./)).toBeVisible();
  await page.getByRole("button", { name: "Show Movies & TV" }).click();
  await expect(ferry).toBeVisible();

  // Remembered on the next page, where Scan is gone and Add opens on films.
  await page.goto("/series");
  await expect(choose("Movies & TV")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("table").getByRole("link", { name: "Harbor Lights" })).toBeVisible();
  await bar.getByRole("link", { name: "Add film/TV" }).click();
  await expect(page.getByLabel("Film or show")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("nav[aria-label=Tabs] > *")).toHaveCount(3);
  await page.locator("div.sticky").getByRole("button", { name: "Books", exact: true }).click();
  await expect(page.getByLabel("Film or show")).toHaveCount(0);
  await expect(page.locator("nav[aria-label=Tabs] > *")).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Quick search says so too, and switching there runs it again.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("night ferry");
  await page.getByRole("option", { name: /in Movies & TV\. Show Movies & TV/ }).click();
  await expect(page.getByRole("option", { name: /^Night Ferry/ })).toBeVisible();
});
