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

const section = (page: Page, name: string) =>
  page.locator("section", { has: page.getByRole("heading", { name, exact: true }) });
const statusButton = (page: Page, label: string) => page.locator("main").getByRole("button", { name: label, exact: true });

/** Start Dune Messiah reading, from its book page. */
async function startReading(page: Page) {
  await openDuneMessiah(page);
  if ((await statusButton(page, "Reading").getAttribute("aria-pressed")) !== "true") {
    await Promise.all([saveOf(page, "status=in_progress"), statusButton(page, "Reading").click()]);
  }
}

/** Put Dune Messiah back to read with no note: later specs share this database. */
async function restore(page: Page) {
  await openDuneMessiah(page);
  if ((await statusButton(page, "Read").getAttribute("aria-pressed")) !== "true") {
    await Promise.all([saveOf(page, "status=read"), statusButton(page, "Read").click()]);
  }
  const summary = page.locator("main").locator("details", { has: page.locator('textarea[name="notes"]') }).locator("summary");
  if ((await summary.textContent())?.trim() !== "Add a note…") {
    await summary.click();
    await page.locator("main").getByLabel("Note").fill("");
    await Promise.all([saveOf(page, "intent=set_notes"), page.locator("main").getByLabel("Note").press("Tab")]);
  }
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Finished keeps the row with a note box, saves the note, and the book leaves Reading after reload", async ({ page }) => {
    await login(page);
    try {
      await startReading(page);
      await page.goto("/");
      const reading = section(page, "Reading");
      const row = reading.locator("li", { hasText: "Dune Messiah" });
      await expect(row).toBeVisible();
      await Promise.all([saveOf(page, "status=read"), row.getByRole("button", { name: "Finished" }).click()]);
      await expect(row).toContainText("Marked read");

      await row.getByText("Add a note…").click();
      await row.getByLabel("Note").fill("now note");
      await Promise.all([saveOf(page, "now+note"), row.getByLabel("Note").press("Tab")]);
      await expect(row.getByRole("status").filter({ hasText: "Saved" }).last()).toBeVisible();
      await expect(row.locator("summary", { hasText: "now note" })).toBeVisible();

      await page.reload();
      await expect(section(page, "Reading").getByText("Dune Messiah")).toHaveCount(0);
      await expect(section(page, "Recently changed").getByRole("link", { name: "Dune Messiah" })).toBeVisible();
      // The note was the last change, so the row says so rather than the status move before it.
      await expect(section(page, "Recently changed").locator("li", { hasText: "Dune Messiah" })).toContainText("note edited");
    } finally {
      await restore(page);
    }
  });

  test("Undo puts a finished book back in progress", async ({ page }) => {
    await login(page);
    try {
      await startReading(page);
      await page.goto("/");
      const row = section(page, "Reading").locator("li", { hasText: "Dune Messiah" });
      await Promise.all([saveOf(page, "status=read"), row.getByRole("button", { name: "Finished" }).click()]);
      await Promise.all([saveOf(page, "status=in_progress"), row.getByRole("button", { name: "Undo" }).click()]);
      await page.reload();
      await expect(section(page, "Reading").locator("li", { hasText: "Dune Messiah" }).getByRole("button", { name: "Finished" })).toBeVisible();
    } finally {
      await restore(page);
    }
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 412, height: 900 } });

  test("Now's Finished button is reachable on a phone", async ({ page }) => {
    await login(page);
    try {
      await startReading(page);
      await page.goto("/");
      const finished = section(page, "Reading").locator("li", { hasText: "Dune Messiah" }).getByRole("button", { name: "Finished" });
      await expect(finished).toBeVisible();
      await Promise.all([saveOf(page, "status=read"), finished.click()]);
      await expect(section(page, "Reading")).toContainText("Marked read");
    } finally {
      await restore(page);
    }
  });
});
