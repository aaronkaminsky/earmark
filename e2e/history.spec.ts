import { expect, test, type Page } from "@playwright/test";

async function login(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
}

const HEAD = "Duration,Start Time,Bookmark,Latest Bookmark,Profile Name,Country,Supplemental Video Type,Attributes,Device Type,Title";
const line = (title: string, day: string, { profile = "Ann", took = "00:40:00", extra = "" } = {}) =>
  `${took},${day} 18:00:00,00:40:00,00:40:00,${profile},US (United States),${extra},,TV,"${title}"`;
const FILE = [
  HEAD,
  ...[1, 2, 3, 4].map((n) => line(`Salt Roads: Season 1: Winter ${n} (Episode ${n})`, `2019-03-0${n}`)),
  line("Salt Roads: Season 2: Thaw (Episode 1)", "2020-03-02"),
  line("Salt Years", "2018-03-02", { took: "01:35:00" }),
  line("Paper Moons", "2017-03-02", { took: "01:35:00" }),
  line("Harbor Lights", "2017-03-02", { extra: "TRAILER" }),
  line("Harbor Lights: Season 1: One (Episode 1)", "2017-03-02", { profile: "Bo" }),
].join("\n");

test("load a Netflix file, sort it over two sittings, add what is yours and undo it", async ({ page }) => {
  await login(page);
  await page.goto("/import");
  await page.getByLabel("Netflix viewing file").setInputFiles({ name: "ViewingActivity.csv", mimeType: "text/csv", buffer: Buffer.from("Title,Date\nFog,1/1/19") });
  await expect(page.getByRole("alert")).toContainText("Choose ViewingActivity.csv");
  await page.getByLabel("Netflix viewing file").setInputFiles({ name: "ViewingActivity.csv", mimeType: "text/csv", buffer: Buffer.from(FILE) });
  await page.getByLabel("Your profile").selectOption("Ann");
  await expect(page.getByText("1 show and 2 films. Not counted: 1 trailer or clip, and 0 titles")).toBeVisible();
  await page.getByRole("button", { name: "Look these up" }).click();
  await page.waitForURL("/import/netflix");

  const roads = page.locator("li", { hasText: "Salt Roads" }).first();
  await expect(roads).toContainText("1 of 3 episodes, stopped at 1", { timeout: 15_000 });
  await expect(page.getByRole("checkbox", { name: "Add Salt Roads" })).toBeChecked();
  await expect(page.getByText("Harbor Lights")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Add Salt Years" }).uncheck();
  await expect(page.getByRole("button", { name: "Add 1 ticked" })).toBeVisible();
  await page.getByRole("button", { name: "Pick up season 2 of Salt Roads again" }).click();
  await expect(page.getByLabel("Status of season 2 of Salt Roads")).toHaveValue("in_progress");

  // Leaving and coming back finds it as it was.
  await page.goto("/import");
  await page.getByRole("link", { name: "Carry on with the review" }).click();
  await expect(page.getByRole("checkbox", { name: "Add Salt Years" })).not.toBeChecked();
  await expect(page.getByLabel("Status of season 2 of Salt Roads")).toHaveValue("in_progress");

  await page.getByRole("link", { name: /^Couldn't match/ }).click();
  await page.getByRole("button", { name: "Search for Paper Moons" }).click();
  await page.getByLabel("Film or show").fill("salt years");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Match to Salt Years, 2012, film" }).click();
  await expect(page.getByText("Netflix calls it Paper Moons")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Add Paper Moons" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Add Paper Moons" }).uncheck();
  await page.getByRole("button", { name: "Leave out 1 unticked" }).click();
  await expect(page.getByText("Nothing here.")).toBeVisible();

  await page.getByRole("link", { name: /^Probably yours/ }).click();
  await page.getByRole("button", { name: "Add 1 ticked" }).click();
  await expect(page.getByRole("checkbox", { name: "Add Salt Roads" })).toHaveCount(0);
  await page.getByRole("link", { name: /^Done/ }).click();
  await expect(page.locator("li", { hasText: "Paper Moons" })).toContainText("Left out");
  await page.getByRole("link", { name: "Salt Roads" }).click();
  await expect(page.locator("p", { hasText: "Watching now:" })).toContainText("Season 2, episode 1 of 3");

  await page.goto("/undo");
  await page.locator("li", { hasText: 'Added "Salt Roads" from Netflix' }).getByRole("button", { name: /Undo/ }).click();
  await page.waitForURL("/import/netflix");
  await expect(page.getByRole("checkbox", { name: "Add Salt Roads" })).toBeChecked();
  await page.goto("/library?q=salt+roads");
  await expect(page.locator("tbody tr", { hasText: "Salt Roads" })).toHaveCount(0);
});
