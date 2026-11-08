import { expect, test } from "@playwright/test";

// Reserved fixture series (app/providers/fixture.server.ts): Group Saga, a main series with a
// translation at #2, a novella tagged by its anthology, a two-book spinoff and a box set.
const jsonl = '{"title":"Group Dawn / Group Testauthor.","authors":["Testauthor, Group."],"isbns":["9780000000325"],"series":["Group Saga ; bk. 1."]}';

test("a grouped series page: groups, tags, hidden list, progress, next up and the track switch", async ({ page }) => {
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
  await page.locator("tr", { has: page.locator(`a[href="/import/${batchId}"]`) }).getByRole("button", { name: "Process" }).click();
  await page.waitForURL(/\/import\/\d+/);

  await page.goto("/?q=group");
  await page.click("table >> text=Group Saga");
  await page.waitForURL(/\/series\/\d+/);
  await page.getByRole("button", { name: "Match now" }).click();
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  for (const heading of ["Main series", "Spinoff: Group Side Stories", "Short stories & novellas"]) {
    await expect(table.getByRole("heading", { name: heading })).toBeVisible();
  }
  await expect(table.locator("tr", { hasText: "Group Interlude" })).toContainText("in the anthology Mixed Tales");

  // The hidden entries are listed only inside the collapsed details.
  const hidden = table.locator("details", { hasText: "Show 2 hidden" });
  await expect(hidden.getByText("Grupo Ascenso")).toBeHidden();
  await hidden.locator("summary").click();
  await expect(hidden).toContainText("Grupo Ascenso");
  await expect(hidden).toContainText("box set");

  await expect(page.getByText(/^Progress:/)).toContainText("Main series 1/2");
  await expect(page.getByText("Next up: Group Rising", { exact: true })).toBeVisible();

  await expect(page.getByRole("button", { name: "Volumes" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Issues" })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Issues" }).click();
  await expect(page.getByRole("button", { name: "Issues" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Volumes" })).toHaveAttribute("aria-pressed", "false");
  // Issues excludes compilation-flagged Group Rising, so the translation takes #2.
  await expect(page.getByText("Next up: Grupo Ascenso", { exact: true })).toBeVisible();
});
