import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

/** core-loop imports Dune, so Dune Messiah exists by the time this spec runs. */
async function openDuneMessiah(page: Page) {
  await page.goto("/library?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);
}

const saveOf = (page: Page, fragment: string) =>
  page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/works/")
    && (r.request().postData() ?? "").includes(fragment));
const mainButton = (page: Page, label: string) => page.locator("main").getByRole("button", { name: label, exact: true });
const upNext = (page: Page) => page.locator("section", { has: page.getByRole("heading", { name: "Up next", exact: true }) });

test("High puts a book first on Up next; Snooze from its menu takes it off and the Library finds it", async ({ page }) => {
  await login(page);
  await openDuneMessiah(page);
  await Promise.all([saveOf(page, "status=want_to_read"), mainButton(page, "Want to read").click()]);
  const priority = page.locator("main").getByRole("form", { name: "Priority" });
  await Promise.all([saveOf(page, "priority=high"), priority.getByRole("button", { name: "High", exact: true }).click()]);

  await page.goto("/");
  await expect(upNext(page).locator("li").first()).toContainText("Dune Messiah");
  await expect(upNext(page).locator("li").first()).toContainText("High");

  await upNext(page).getByLabel("Priority for Dune Messiah").click();
  await Promise.all([saveOf(page, "priority=snoozed"), upNext(page).getByRole("button", { name: "Snooze", exact: true }).click()]);
  await expect(upNext(page)).not.toContainText("Dune Messiah");

  await page.goto("/library?priority=snoozed");
  await expect(page.locator("table")).toContainText("Dune Messiah");

  // Later specs share this database: put Dune Messiah back to read with no priority.
  await openDuneMessiah(page);
  await Promise.all([saveOf(page, "intent=set_priority"), priority.getByRole("button", { name: "Normal", exact: true }).click()]);
  await Promise.all([saveOf(page, "status=read"), mainButton(page, "Read").click()]);
});
