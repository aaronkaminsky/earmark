import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

/** Plot Keeper, which the first test adds, in the Edit view. */
async function editPlotKeeper(page: Page) {
  await login(page);
  await page.goto("/?q=plot+keeper");
  await page.locator("table").getByRole("link", { name: "Plot Keeper", exact: true }).click();
  await page.waitForURL(/\/works\/\d+/);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("link", { name: "Done", exact: true })).toBeVisible();
}
const box = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const undo = async (page: Page, saved: string) => {
  await expect(page.getByText(saved, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Undone")).toBeVisible();
};

test("a new book gets its plot by itself, and an edited plot stays", async ({ page }) => {
  await login(page);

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

test("tagline, pages and tags save by themselves and can be undone", async ({ page }) => {
  await editPlotKeeper(page);
  await box(page, "Tagline").fill("My line");
  await box(page, "Tagline").press("Enter");
  await undo(page, "Tagline saved");
  await expect(box(page, "Tagline")).toHaveValue("Every book has one.");

  await box(page, "Pages").fill("lots");
  await box(page, "Pages").press("Enter");
  await expect(page.getByText("Enter a whole number of pages.")).toBeVisible();
  await box(page, "Pages").fill("250");
  await box(page, "Pages").press("Enter");
  await undo(page, "Pages saved");
  await expect(box(page, "Pages")).toHaveValue("212");

  const tags = page.getByRole("list", { name: "Tags" });
  await box(page, "Add a tag").fill("Libraries, Cats");
  await box(page, "Add a tag").press("Enter");
  await expect(tags.getByRole("listitem").filter({ hasText: "Cats" })).toBeVisible();
  await expect(box(page, "Add a tag")).toHaveValue("");
  await tags.getByRole("button", { name: "Remove tag Libraries" }).click();
  await undo(page, "Libraries removed");
  await expect(tags).toContainText("Libraries");
});

test("an ISBN saves only when asked to, a bad or taken one is refused, and another book's offers a switch", async ({ page }) => {
  await editPlotKeeper(page);
  const isbn = page.getByRole("textbox", { name: /^ISBN / });
  await expect(isbn).toHaveValue("9780000000417");
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST") posts++; });
  await isbn.fill("9780000000514");
  await isbn.press("Tab");
  await page.waitForTimeout(300);
  expect(posts).toBe(0);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(isbn).toHaveValue("9780000000417");

  await box(page, "Add an ISBN").fill("9780000000515");
  await box(page, "Add an ISBN").press("Enter");
  await expect(page.getByText("That isn't a valid ISBN. Check the digits.")).toBeVisible();

  // Matched by hand first: only a chosen match can disagree with an ISBN.
  await page.getByRole("link", { name: "Change", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Search Hardcover" })).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Search Hardcover" })).toHaveValue("Plot Keeper Plot Testauthor");
  await page.getByRole("button", { name: "Match to Plot Keeper, 2019" }).click();
  await expect(page.getByRole("region", { name: "Match on Hardcover" })).toHaveCount(0);
  const facts = page.getByRole("region", { name: "About this book" });
  await expect(facts.getByRole("link", { name: "Plot Keeper", exact: true })).toBeVisible();

  await isbn.fill("978-0-00-000051-4");
  await page.getByRole("button", { name: "Change ISBN" }).click();
  await expect(isbn).toHaveValue("9780000000514");
  await expect(facts).toContainText("On Hardcover, this ISBN is “Plot Keeper: Annotated”.");
  await page.getByRole("button", { name: "Match to that instead" }).click();
  await expect(facts.getByRole("link", { name: "Plot Keeper: Annotated" })).toBeVisible();
  await expect(facts).not.toContainText("On Hardcover, this ISBN");
  // What the old match supplied is gone, and the new one's own arrives without a reload; the user's plot stays.
  await expect(box(page, "Tagline")).toHaveValue("Now with notes.");
  await expect(box(page, "Pages")).toHaveValue("340");
  await expect(box(page, "Plot")).toHaveValue("My own words about it.");
});

test("unlinking clears what the match gave and is undone exactly; the rating links to Hardcover", async ({ page }) => {
  await editPlotKeeper(page);
  const work = new URL(page.url()).pathname;
  const facts = page.getByRole("region", { name: "About this book" });
  await expect(facts.getByRole("link", { name: "3.5 of 5" })).toHaveAttribute("href", `${work}/hardcover`);
  const there = await page.request.get(`${work}/hardcover`, { maxRedirects: 0 });
  expect([there.status(), there.headers().location]).toEqual([302, "https://hardcover.app/books/plot-keeper-annotated"]);

  await page.getByRole("button", { name: "Unlink from Hardcover" }).click();
  await expect(facts).toContainText("Not matched");
  await expect(box(page, "Tagline")).toHaveValue("");
  // Refused for good: another visit's lookup by ISBN finds the same book and leaves it.
  await page.reload();
  await expect(facts).toContainText("Not matched");
  await expect(box(page, "Pages")).toHaveValue("");
  await page.getByRole("link", { name: "Find a match" }).click();
  await page.getByRole("button", { name: "Match to Plot Keeper: Annotated, 2021" }).click();
  await expect(box(page, "Tagline")).toHaveValue("Now with notes.");
  await page.getByRole("button", { name: "Unlink from Hardcover" }).click();
  await undo(page, "Hardcover match removed");
  await expect(facts.getByRole("link", { name: "Plot Keeper: Annotated" })).toBeVisible();
  await expect(box(page, "Pages")).toHaveValue("340");
});

test("without JavaScript the new fields save too, and a phone shows them without scrolling sideways", async ({ browser, baseURL, page }) => {
  await editPlotKeeper(page);
  const url = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${url.split("?")[0]}?hcQ=plot+keeper`);
  await expect(page.getByRole("region", { name: "Match on Hardcover" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  const context = await browser.newContext({ javaScriptEnabled: false, baseURL, storageState: await page.context().storageState() });
  const plain = await context.newPage();
  await plain.goto(`${url.split("?")[0]}?edit=1`);
  await box(plain, "Pages").fill("111");
  await plain.getByRole("button", { name: "Save Pages" }).click();
  await expect(box(plain, "Pages")).toHaveValue("111");
  await plain.getByRole("textbox", { name: /^ISBN / }).fill("123");
  await plain.getByRole("button", { name: /^Save ISBN/ }).click();
  await expect(plain.getByRole("alert").first()).toContainText("That isn't a valid ISBN");
  await plain.getByRole("button", { name: "Remove tag Cats" }).click();
  await expect(plain.getByRole("button", { name: "Remove tag Cats" })).toHaveCount(0);
  await plain.getByRole("link", { name: "Change", exact: true }).click();
  await plain.getByRole("button", { name: "Match to Plot Keeper, 2019" }).click();
  await expect(plain.getByRole("region", { name: "Match on Hardcover" })).toContainText("This book's match");
  await context.close();
});
