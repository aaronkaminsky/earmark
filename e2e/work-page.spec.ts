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

const openEdit = async (page: Page) => {
  await copy(page).getByRole("link", { name: "Edit", exact: true }).click();
  await expect(copy(page).getByRole("link", { name: "Done", exact: true })).toBeVisible();
};
const field = (page: Page, label: string) => copy(page).getByLabel(label, { exact: true });
/** The toast sits outside the page's own content. */
const toast = (page: Page) => page.locator("div[aria-live=polite]");

test("Edit stays on from book to book until Done, and E switches it except while typing", async ({ page }) => {
  await openDuneMessiah(page);
  await expect(copy(page).getByRole("link", { name: "Edit", exact: true })).toBeVisible();
  await expect(field(page, "Title")).toHaveCount(0);
  await page.keyboard.press("e");
  await expect(field(page, "Title")).toHaveValue("Dune Messiah");
  await field(page, "Title").focus();
  await field(page, "Title").evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(t.value.length, t.value.length));
  await page.keyboard.press("e");
  await expect(field(page, "Title")).toHaveValue("Dune Messiahe");
  await page.keyboard.press("Escape");
  await expect(field(page, "Title")).toHaveValue("Dune Messiah");

  await page.goto("/?q=dune");
  await page.locator("table").getByRole("link", { name: "Dune", exact: true }).click();
  await page.waitForURL(/\/works\/\d+/);
  await expect(field(page, "Title")).toHaveValue("Dune");
  await copy(page).getByRole("link", { name: "Done", exact: true }).click();
  await expect(field(page, "Title")).toHaveCount(0);
  await expect(page).toHaveURL(/\/works\/\d+$/);
  await page.reload();
  await expect(field(page, "Title")).toHaveCount(0);
});

test("a field saves when left, names what saved, and Undo puts it back", async ({ page }) => {
  await openDuneMessiah(page);
  await openEdit(page);
  const title = field(page, "Title");
  try {
    let posts = 0;
    page.on("request", (r) => { if (r.method() === "POST") posts++; });
    await title.focus();
    await title.press("Tab");
    await page.waitForTimeout(300);
    expect(posts).toBe(0);

    await title.fill("Dune Messiah Two");
    await Promise.all([saveOf(page, "intent=set_title"), title.press("Enter")]);
    await expect(toast(page)).toContainText("Title saved");
    await Promise.all([saveOf(page, "undoing=1"), toast(page).getByRole("button", { name: "Undo" }).click()]);
    await expect(toast(page)).toContainText("Undone");
    await expect(title).toHaveValue("Dune Messiah");

    await title.fill("");
    await title.press("Enter");
    await expect(copy(page).getByRole("alert")).toHaveText("A book needs a title.");
    await title.focus();
    await title.press("Escape");
    await expect(title).toHaveValue("Dune Messiah");
    await expect(copy(page).getByRole("alert")).toHaveCount(0);
  } finally {
    await page.reload();
    if ((await title.inputValue()) !== "Dune Messiah") {
      await title.fill("Dune Messiah");
      await Promise.all([saveOf(page, "intent=set_title"), title.press("Enter")]);
    }
  }
});

test("a save that fails keeps the text, and after leaving the page it can be tried again", async ({ page }) => {
  await openDuneMessiah(page);
  await openEdit(page);
  const url = page.url().split("?")[0];
  const before = await field(page, "Published").inputValue();
  await page.route("**/works/**", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await field(page, "Published").fill("1970");
  await field(page, "Published").press("Enter");
  await expect(copy(page).getByRole("alert")).toContainText("Couldn't save");
  await expect(field(page, "Published")).toHaveValue("1970");
  await expect(toast(page)).toBeEmpty();
  try {
    await page.getByRole("link", { name: "Series", exact: true }).first().click();
    await page.waitForURL(/\/series$/);
    await expect(toast(page)).toContainText("Couldn't save");
    await page.unroute("**/works/**");
    await Promise.all([saveOf(page, "1970"), toast(page).getByRole("button", { name: "Try again" }).click()]);
    await expect(toast(page)).toContainText("Published saved");
    await page.goto(url);
    await expect(field(page, "Published")).toHaveValue("1970");
  } finally {
    await page.unroute("**/works/**");
    await page.goto(url);
    await field(page, "Published").fill(before);
    await Promise.all([saveOf(page, "intent=set_published"), field(page, "Published").press("Enter")]);
  }
});

test("a plot that a lookup replaces while its box is open is not saved back over it", async ({ page }) => {
  await openDuneMessiah(page);
  await openEdit(page);
  const url = page.url().split("?")[0];
  const plot = page.getByRole("textbox", { name: "Plot" });
  const before = await plot.inputValue();
  const lookup = (text: string) => page.request.post(url, { form: { intent: "set_plot", plot: text, source: "hardcover" } });
  try {
    await plot.focus();
    await lookup("Found while you were looking.");
    // Any save refreshes the page's data. Pressed from script, so the cursor stays in the plot box.
    const refreshed = page.waitForResponse((r) => r.request().method() === "GET" && r.url().includes("/works/"));
    await status(page, "Read").evaluate((b: HTMLButtonElement) => b.click());
    await refreshed;
    await expect(plot).toBeFocused();
    let posts = 0;
    page.on("request", (r) => { if (r.method() === "POST") posts++; });
    await plot.press("Tab");
    await expect(plot).toHaveValue("Found while you were looking.");
    await page.waitForTimeout(300);
    expect(posts).toBe(0);
    await expect(copy(page).getByText("From Hardcover. If you change it")).toBeVisible();
  } finally {
    await lookup(before);
  }
});

test("a series is added by name, and Undo removes the series it created", async ({ page }) => {
  await openDuneMessiah(page);
  await openEdit(page);
  const add = field(page, "Add to a series");
  const token = copy(page).locator("li", { has: page.getByRole("link", { name: "E2E Edit Saga" }) });
  await add.fill("E2E Edit Saga");
  await expect(copy(page).getByRole("button", { name: "Add as new" })).toBeVisible();
  await Promise.all([saveOf(page, "add_to_series"), add.press("Enter")]);
  await expect(toast(page)).toContainText("a new series");
  const undoAdd = toast(page).getByRole("button", { name: "Undo" });
  await expect(token).toHaveCount(1);
  await expect(add).toHaveValue("");
  await Promise.all([saveOf(page, "undoing=1"), undoAdd.click()]);
  await expect(token).toHaveCount(0);
  await expect(copy(page).locator("datalist option[value='E2E Edit Saga']")).toHaveCount(0);
});

test("without JavaScript, Edit is a link and each field has a Save button", async ({ browser, baseURL, page }) => {
  await openDuneMessiah(page);
  const url = page.url();
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL, storageState: await page.context().storageState() });
  const plain = await context.newPage();
  await plain.goto(url);
  await plain.getByRole("link", { name: "Edit", exact: true }).click();
  const title = plain.getByLabel("Title", { exact: true });
  await expect(title).toHaveValue("Dune Messiah");
  await title.fill("Plain Messiah");
  await plain.getByRole("button", { name: "Save Title" }).click();
  await expect(title).toHaveValue("Plain Messiah");
  await title.fill("Dune Messiah");
  await plain.getByRole("button", { name: "Save Title" }).click();
  await expect(title).toHaveValue("Dune Messiah");
  await title.fill(" ");
  await plain.getByRole("button", { name: "Save Title" }).click();
  await expect(plain.getByRole("alert").first()).toHaveText("A book needs a title.");
  await plain.getByRole("link", { name: "Done", exact: true }).click();
  await expect(title).toHaveCount(0);
  await context.close();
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

test("a date still to come marks the book not out yet, and Undo takes both back", async ({ page }) => {
  await openDuneMessiah(page);
  await openEdit(page);
  const published = field(page, "Published");
  const before = await published.inputValue();
  const next = new Date().getFullYear() + 1;
  const box = copy(page).getByRole("checkbox", { name: "Not out yet" });
  await expect(box).toHaveAttribute("aria-checked", "false");
  try {
    await published.fill(`${next}-05-04`);
    await Promise.all([saveOf(page, "intent=set_published"), published.press("Enter")]);
    await expect(published).toHaveValue(`May 4, ${next}`);
    await expect(box).toHaveAttribute("aria-checked", "true");
    await Promise.all([saveOf(page, "undoing=1"), toast(page).getByRole("button", { name: "Undo" }).click()]);
    await expect(published).toHaveValue(before);
    await expect(box).toHaveAttribute("aria-checked", "false");
  } finally {
    await page.reload();
    if ((await published.inputValue()) !== before) {
      await published.fill(before);
      await Promise.all([saveOf(page, "intent=set_published"), published.press("Enter")]);
      if ((await box.getAttribute("aria-checked")) === "true") await box.click();
    }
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
  test("the Edit view fits", async ({ page }) => {
    await openDuneMessiah(page);
    await openEdit(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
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
