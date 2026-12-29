import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

test("a film and a show: add, move the bookmark, finish a season, and the next one is up", async ({ page }) => {
  await login(page);

  await page.goto("/add");
  await page.getByRole("link", { name: "Movies & TV" }).click();
  await page.getByLabel("Film or show").fill("ferry");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.locator("li", { hasText: "Night Ferry" }).getByLabel("Status").selectOption({ label: "Watched" });
  await page.getByRole("button", { name: "Add Night Ferry" }).click();
  await page.waitForURL(/\/works\/\d+/);
  await expect(page.getByRole("heading", { name: "Night Ferry" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Wikipedia" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Goodreads" })).toHaveCount(0);

  await page.goto("/add?kind=screen&q=harbor");
  await page.getByRole("link", { name: "Choose seasons of Harbor Lights" }).click();
  const follow = page.getByRole("checkbox", { name: /Follow this show/ });
  await expect(follow).not.toBeChecked();
  await page.getByLabel("I've watched through").selectOption({ label: "Season 1" });
  await expect(follow).toBeChecked();
  await page.getByLabel("I'm partway through").selectOption({ label: "Season 2" });
  await page.getByLabel("Last episode watched").fill("4");
  await page.getByRole("button", { name: "Add show" }).click();
  await page.waitForURL(/\/series\/\d+/);
  await expect(page.locator("p", { hasText: "Watching now:" })).toContainText("Season 2, episode 4 of 9");
  const series = page.url();

  await page.goto("/");
  const row = page.locator("li", { hasText: "Harbor Lights: Season 2" }).first();
  await row.getByRole("button", { name: "Watched episode 5" }).click();
  await expect(row.getByRole("button", { name: "Watched episode 6" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Harbor Lights: Season 3" })).toHaveCount(0);

  await row.getByRole("link", { name: "Harbor Lights: Season 2" }).first().click();
  await page.waitForURL(/\/works\/\d+/);
  await expect(page.getByLabel("Last episode watched")).toHaveValue("5");
  await page.getByRole("button", { name: "Watched", exact: true }).click();
  await expect(page.getByLabel("Last episode watched")).toHaveCount(0);

  // Not watched takes the status away, and Undo gives it back.
  const notWatched = page.getByRole("button", { name: "Not watched", exact: true });
  await expect(notWatched).toHaveAttribute("aria-pressed", "false");
  await notWatched.click();
  await expect(page.getByText("Choose a status to add a rating or note.")).toBeVisible();
  await expect(notWatched).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("button", { name: "Watched", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.goto("/");
  await expect(page.getByRole("link", { name: "Harbor Lights: Season 3" }).first()).toBeVisible();
  await page.goto(series);
  await expect(page.locator("p", { hasText: "Watched up to:" })).toContainText("Season 2");

  await page.goto("/credits");
  await expect(page.getByRole("img", { name: "TMDB" })).toBeVisible();
});

test("an announced season of a followed show turns up in Releases and is added to its show", async ({ page }) => {
  await login(page);
  await page.goto("/releases");
  await page.getByRole("button", { name: /^Check/ }).first().click();
  const group = page.locator("details", { has: page.getByRole("heading", { name: /^Harbor Lights/ }) });
  await expect(group).toBeVisible({ timeout: 20_000 });
  await group.locator("summary").click();
  const row = group.locator("li", { hasText: "Harbor Lights: Season 5" });
  await expect(row.getByRole("button", { name: "Other series…" })).toHaveCount(0);
  await row.getByRole("button", { name: "Add", exact: true }).click();
  await expect(group.locator("li[data-settled]")).toContainText('Added "Harbor Lights: Season 5"');
  await expect(group.locator("li:not([data-settled])")).toHaveCount(0);

  await page.goto("/library?q=season+5");
  const added = page.locator("tbody tr", { hasText: "Harbor Lights: Season 5" });
  await expect(added).toContainText(/want to watch/i);
  await added.getByRole("link", { name: "Harbor Lights: Season 5" }).click();
  await expect(page.getByText(/Not out yet/).first()).toBeVisible();
});
