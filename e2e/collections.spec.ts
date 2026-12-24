import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}
async function addByHand(page: Page, title: string, author: string) {
  await page.goto(`/add?q=${encodeURIComponent(title)}`);
  const form = page.getByRole("form", { name: "Add a book by hand" });
  if (!(await form.isVisible())) await page.locator("summary", { has: page.getByText(/hand/) }).click();
  await form.getByLabel("Title").fill(title);
  await form.getByLabel(/^Authors/).fill(author);
  await form.locator('select[name="status"]').selectOption("want_to_read");
  await form.getByRole("button").click();
  await page.waitForURL(/\/works\/\d+/);
  return page.url().split("?")[0];
}
const contents = (page: Page) => page.getByRole("region", { name: "What's in it" });
const rows = (page: Page) => contents(page).getByRole("listitem").filter({ has: page.getByRole("button", { name: /off the list$/ }) });
const box = (page: Page) => page.getByLabel("Add a story or book");
const undo = async (page: Page) => {
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Undone")).toBeVisible();
};

test("a collection in no series is filled in on its own page, and finishing it finishes its stories", async ({ page }) => {
  await login(page);
  const story = await addByHand(page, "Omnibus Novella", "Omni Testauthor");
  const omnibus = await addByHand(page, "Omnibus Whole", "Omni Testauthor");

  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Collection of stories" }).click();
  await expect(contents(page)).toContainText("Nothing listed yet.");

  await box(page).fill("Omnibus Novella");
  await expect(contents(page).getByRole("button", { name: "Add your book" })).toBeVisible();
  await page.getByLabel("Number in the collection").fill("1");
  await page.getByLabel("Number in the collection").press("Enter");
  await expect(rows(page)).toHaveText([/#1.*Omnibus Novella.*Want to read/]);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("Omnibus Afterword");
  await contents(page).getByRole("button", { name: "Add as a story" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(contents(page)).toContainText("2 stories · 1 also in your library");

  await page.getByRole("button", { name: "Take Omnibus Novella off the list" }).click();
  await expect(rows(page)).toHaveText([/Omnibus Afterword/]);
  await undo(page);
  await expect(rows(page)).toHaveText([/#1.*Omnibus Novella/, /Omnibus Afterword/]);

  await page.getByRole("button", { name: "Add Omnibus Afterword to library" }).click();
  await expect(contents(page)).toContainText("2 stories · 2 also in your library");
  await undo(page);
  await expect(contents(page)).toContainText("2 stories · 1 also in your library");

  await page.getByRole("link", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.getByText("Marked Read, with 1 story in it")).toBeVisible();
  await expect(contents(page).getByRole("listitem").first()).toContainText("Read");
  await undo(page);
  await expect(contents(page).getByRole("listitem").first()).toContainText("Want to read");
  await expect(page.getByRole("button", { name: "Want to read" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.getByText("Marked Read, with 1 story in it")).toBeVisible();
  await page.goto(story);
  await expect(page.getByText("Read in Omnibus Whole")).toBeVisible();
  await page.goto(omnibus);
});

test("Undo beside a book finished on Now puts its stories back too", async ({ page }) => {
  await login(page);
  await page.goto("/?q=omnibus+whole");
  await page.locator("table").getByRole("link", { name: "Omnibus Whole" }).click();
  await page.waitForURL(/\/works\/\d+/);
  await page.getByRole("button", { name: "Reading", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reading", exact: true })).toHaveAttribute("aria-pressed", "true");
  await contents(page).getByRole("link", { name: "Omnibus Novella" }).click();
  await page.waitForURL(/\/works\/\d+/);
  await page.getByRole("button", { name: "Want to read" }).click();
  await expect(page.getByRole("button", { name: "Want to read" })).toHaveAttribute("aria-pressed", "true");
  const story = page.url();

  await page.goto("/");
  const item = page.getByRole("listitem").filter({ hasText: "Omnibus Whole" }).filter({ has: page.getByRole("button", { name: "Finished" }) });
  const finished = page.getByRole("listitem").filter({ hasText: "Omnibus Whole" }).filter({ hasText: "Marked read" });
  await item.getByRole("button", { name: "Finished" }).click();
  await expect(page.getByText("Marked Read, with 1 story in it")).toBeVisible();
  await finished.getByRole("button", { name: "Undo" }).click();
  await expect(item).toBeVisible();
  await page.goto(story);
  await expect(page.getByRole("button", { name: "Want to read" })).toHaveAttribute("aria-pressed", "true");
});

test("without JavaScript the list can be changed too, and a phone shows it without scrolling sideways", async ({ browser, baseURL, page }) => {
  await login(page);
  await page.goto("/?q=omnibus+whole");
  await page.locator("table").getByRole("link", { name: "Omnibus Whole" }).click();
  await page.waitForURL(/\/works\/\d+/);
  const url = `${page.url().split("?")[0]}?edit=1`;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  await expect(rows(page)).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  const context = await browser.newContext({ javaScriptEnabled: false, baseURL, storageState: await page.context().storageState() });
  const plain = await context.newPage();
  await plain.goto(url);
  await box(plain).fill("Omnibus Foreword");
  await box(plain).press("Enter");
  await expect(rows(plain)).toHaveCount(3);
  await plain.getByRole("button", { name: "Take Omnibus Foreword off the list" }).click();
  await expect(rows(plain)).toHaveCount(2);
  await box(plain).fill("Omnibus Novella");
  await box(plain).press("Enter");
  await expect(plain.getByRole("alert").first()).toContainText("already on the list");
  await context.close();
});
