import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 800 } });

async function openDuneMessiah(page: Page) {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");
  // core-loop imports Dune, so this work exists by the time this spec runs.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);
}

const copy = (page: Page) => page.locator("main");
const status = (page: Page, label: string) => copy(page).getByRole("button", { name: label, exact: true });
const noteBox = (page: Page) => copy(page).getByLabel("Note");

/**
 * Resolves once the save whose body contains `fragment` has been answered. "Saved" and the
 * pressed state are not enough: both can show for an earlier save while a later one is in flight.
 */
const saveOf = (page: Page, fragment: string) =>
  page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/works/")
    && (r.request().postData() ?? "").includes(fragment));

/** Put Dune Messiah back to read, no rating, no note: later specs share this database. */
async function restore(page: Page) {
  await page.reload();
  if ((await status(page, "Read").getAttribute("aria-pressed")) !== "true") {
    await Promise.all([saveOf(page, "status=read"), status(page, "Read").click()]);
  }
  const pressedStar = copy(page).locator('button[aria-label*="star"][aria-pressed="true"]');
  if (await pressedStar.count()) await Promise.all([saveOf(page, "intent=set_rating"), pressedStar.click()]);
  const summary = copy(page).locator("details", { has: page.locator('textarea[name="notes"]') }).locator("summary");
  if ((await summary.textContent())?.trim() !== "Add a note…") {
    await summary.click();
    await noteBox(page).fill("");
    await Promise.all([saveOf(page, "intent=set_notes"), noteBox(page).press("Tab")]);
  }
}

test("status, rating and note save in place and survive a reload", async ({ page }) => {
  await openDuneMessiah(page);
  const url = page.url();
  try {
    await Promise.all([saveOf(page, "status=in_progress"), status(page, "Reading").click()]);
    await expect(copy(page).getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await Promise.all([saveOf(page, "rating=4"), copy(page).getByRole("button", { name: "4 stars" }).click()]);
    await copy(page).getByText("Add a note…").click();
    await noteBox(page).fill("e2e note");
    await Promise.all([saveOf(page, "e2e"), noteBox(page).press("Tab")]);
    expect(page.url()).toBe(url);

    await page.reload();
    await expect(status(page, "Reading")).toHaveAttribute("aria-pressed", "true");
    await expect(copy(page).getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");
    await expect(copy(page).locator("summary", { hasText: "e2e note" })).toBeVisible();
  } finally {
    await restore(page);
  }
});

test("the last of two quick status clicks wins", async ({ page }) => {
  await openDuneMessiah(page);
  try {
    const last = saveOf(page, "status=want_to_read");
    await status(page, "Abandoned").click();
    await status(page, "Want to read").click();
    await last;
    await page.reload();
    await expect(status(page, "Want to read")).toHaveAttribute("aria-pressed", "true");
  } finally {
    await restore(page);
  }
});

test("an unchanged note is not saved on blur", async ({ page }) => {
  await openDuneMessiah(page);
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/works/")) posts++; });
  try {
    await copy(page).getByText("Add a note…").click();
    await noteBox(page).press("Tab");
    await page.waitForTimeout(500);
    expect(posts).toBe(0);

    await copy(page).getByText("Add a note…").click();
    await noteBox(page).fill("x");
    await Promise.all([saveOf(page, "intent=set_notes"), noteBox(page).press("Tab")]);
    expect(posts).toBe(1);
  } finally {
    await restore(page);
  }
});

test("a failed note save keeps the typed note and says so", async ({ page }) => {
  await openDuneMessiah(page);
  await page.route("**/works/**", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await copy(page).getByText("Add a note…").click();
  await noteBox(page).fill("not lost");
  await noteBox(page).press("Tab");
  await expect(copy(page).getByRole("alert")).toContainText("Couldn't save");
  await expect(noteBox(page)).toBeVisible();
  await expect(noteBox(page)).toHaveValue("not lost");
  await expect(page.getByRole("heading", { name: "Dune Messiah" })).toBeVisible();
  await page.unroute("**/works/**");
});

test("a section stays open when its filter leaves the URL", async ({ page }) => {
  await openDuneMessiah(page);
  await copy(page).getByLabel("Edit Creators").click();
  const filter = copy(page).getByLabel("Filter creators by name");
  await filter.fill("zz");
  await filter.press("Enter");
  await page.waitForURL(/creatorQ=zz/);
  await expect(copy(page).getByRole("button", { name: "Add creator" })).toBeVisible();
  await filter.fill("");
  await filter.press("Enter");
  await page.waitForURL((u) => !u.search.includes("zz"));
  await expect(copy(page).getByRole("button", { name: "Add creator" })).toBeVisible();
});

test("edit sections open on demand", async ({ page }) => {
  await openDuneMessiah(page);
  const addCreator = copy(page).getByRole("button", { name: "Add creator" });
  await expect(addCreator).toBeHidden();
  await copy(page).getByLabel("Edit Creators").click();
  await expect(addCreator).toBeVisible();
  await copy(page).getByLabel("Edit Details").click();
  await expect(copy(page).getByRole("textbox", { name: "Title" })).toBeVisible();
});

test("an uploaded PNG with a transparent background is stored on white, not black", async ({ page }) => {
  await openDuneMessiah(page);
  const png = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = c.height = 40;
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  try {
    await copy(page).getByLabel("Change cover").click();
    await copy(page).getByLabel("Cover image", { exact: true }).setInputFiles({ name: "clear.png", mimeType: "image/png", buffer: Buffer.from(png) });
    await copy(page).getByRole("button", { name: "Upload" }).click();
    const uploaded = copy(page).locator('img[src^="/covers/"]');
    await expect(uploaded).toHaveCount(1);
    const src = await uploaded.getAttribute("src");
    const [r, g, b] = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    }, src!);
    expect(Math.min(r, g, b)).toBeGreaterThan(240);
  } finally {
    await page.reload();
    const remove = copy(page).getByRole("button", { name: "Remove my cover" });
    if (await remove.count()) {
      await copy(page).getByLabel("Change cover").click();
      await Promise.all([saveOf(page, "intent=remove_cover"), remove.click()]);
    }
  }
});

test("a pasted cover link shows, and Remove my cover brings back the found cover", async ({ page }) => {
  await openDuneMessiah(page);
  const link = new URL("/favicon.svg", page.url()).href;
  const mine = copy(page).locator(`img[src="${link}"]`);
  try {
    await copy(page).getByLabel("Change cover").click();
    await copy(page).getByLabel("Cover image link").fill(link);
    await Promise.all([saveOf(page, "intent=set_cover_link"), copy(page).getByRole("button", { name: "Use link" }).click()]);
    await expect(mine).toHaveCount(1);

    await Promise.all([saveOf(page, "intent=remove_cover"), copy(page).getByRole("button", { name: "Remove my cover" }).click()]);
    await expect(mine).toHaveCount(0);
  } finally {
    await page.reload();
    const remove = copy(page).getByRole("button", { name: "Remove my cover" });
    if (await remove.count()) {
      await copy(page).getByLabel("Change cover").click();
      await Promise.all([saveOf(page, "intent=remove_cover"), remove.click()]);
    }
  }
});

test("ticking Unpublished reveals the release date, which shows once saved", async ({ page }) => {
  await openDuneMessiah(page);
  await copy(page).getByLabel("Edit Details").click();
  const year = copy(page).getByLabel("First published");
  const before = await year.inputValue();
  const date = copy(page).getByLabel("Release date");
  await expect(date).toBeHidden();
  await copy(page).getByLabel("Unpublished").check();
  await expect(date).toBeVisible();
  const next = new Date().getFullYear() + 1;
  await date.fill(`${next}-05-04`);
  const save = copy(page).locator("form", { has: page.locator('input[value="edit_work"]') }).getByRole("button", { name: /^Save/ });
  try {
    await Promise.all([saveOf(page, "intent=edit_work"), save.click()]);
    await expect(copy(page).getByText(`Unpublished · expected May 4, ${next}`).first()).toBeVisible();
  } finally {
    // Later specs share this database.
    await page.reload();
    await copy(page).getByLabel("Edit Details").click();
    await date.fill("");
    await copy(page).getByLabel("Unpublished").uncheck();
    await year.fill(before);
    await Promise.all([saveOf(page, "intent=edit_work"), save.click()]);
  }
});

test("finishing a book records today; the date can be corrected, added to and removed", async ({ page }) => {
  await openDuneMessiah(page);
  const main = copy(page);
  const dateBox = main.getByLabel("When you read it").and(page.locator(":visible"));
  const today = new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  const dated = (text: string) => main.locator("summary", { hasText: new RegExp(`^${text}$`) });
  const remove = async (text: string) => {
    await dated(text).first().click();
    await Promise.all([saveOf(page, "remove_reading"), main.getByRole("button", { name: "Remove date" }).and(page.locator(":visible")).click()]);
  };
  try {
    await Promise.all([saveOf(page, "status=want_to_read"), status(page, "Want to read").click()]);
    await expect(main.getByRole("form", { name: "Priority" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Read today" })).toHaveCount(0);
    await Promise.all([saveOf(page, "status=read"), status(page, "Read").click()]);
    await expect(dated(today)).toHaveCount(1);
    await expect(main.getByRole("form", { name: "Priority" })).toHaveCount(0);

    await dated(today).click();
    await dateBox.fill("soon");
    await dateBox.press("Enter");
    await expect(main.getByRole("alert")).toContainText("Enter a year, month or day");
    await expect(dateBox).toHaveValue("soon");
    await dateBox.fill("mar 2019");
    await Promise.all([saveOf(page, "intent=set_reading"), dateBox.press("Enter")]);
    await expect(dated("Mar 2019")).toBeVisible();
    await expect(dateBox).toHaveCount(0);

    await Promise.all([saveOf(page, "intent=add_reading"), main.getByRole("button", { name: "Read again" }).click()]);
    await expect(dated(today)).toHaveCount(1);
    await remove(today);
    await expect(dated(today)).toHaveCount(0);
    await remove("Mar 2019");
    await expect(main.locator("summary", { hasText: "Add a read date" })).toBeVisible();
    await expect(main.getByRole("button", { name: "Read today" })).toBeVisible();
  } finally {
    await restore(page);
  }
});

test("Escape closes the cover panel", async ({ page }) => {
  await openDuneMessiah(page);
  const link = copy(page).getByLabel("Cover image link");
  await expect(link).toBeHidden();
  await copy(page).getByLabel("Change cover").click();
  await expect(link).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(link).toBeHidden();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the read date box and the cover panel stay on the screen", async ({ page }) => {
    await openDuneMessiah(page);
    const inView = async (label: string) => {
      const panel = (await copy(page).getByLabel(label).locator("xpath=ancestor::details/div").boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(390);
    };
    await copy(page).locator("summary", { hasText: "Add a read date" }).click();
    await inView("When you read it");
    await page.keyboard.press("Escape");
    await copy(page).getByLabel("Change cover").click();
    await inView("Cover image link");
  });
});
