import { expect, test, type Page } from "@playwright/test";

test("browse creators, open one, rename it", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Earlier specs import Dune, so Frank Herbert exists by the time this runs. The suite
  // shares one database and runs with workers: 1, so specs depend on earlier specs' data.
  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Herbert");
  await page.click("button:has-text('Search')");

  const row = page.getByRole("link", { name: "Frank Herbert", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);

  await expect(page.getByRole("heading", { name: "Frank Herbert", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Dune", exact: true })).toBeVisible();

  try {
    await page.fill('input[name="name"]', "Frank Herbert Renamed");
    await page.click("button:has-text('Rename')");
    await expect(page.getByRole("heading", { name: "Frank Herbert Renamed" })).toBeVisible();
  } finally {
    // Restore the name whatever happened above: creators.spec.ts runs second, and
    // releases.spec.ts needs this creator named exactly "Frank Herbert" because the
    // fixture provider matches that string. A failure between the two renames would
    // otherwise poison every later spec in this run (the e2e database is reset before
    // each fresh run, so it wouldn't carry over to the next one).
    await page.fill('input[name="name"]', "Frank Herbert");
    await page.click("button:has-text('Rename')");
  }
  await expect(page.getByRole("heading", { name: "Frank Herbert", exact: true })).toBeVisible();
});

/** Turns the book page's Edit view on; once on, it stays on from page to page. */
async function openEdit(page: Page) {
  const edit = page.getByRole("link", { name: "Edit", exact: true });
  const done = page.getByRole("link", { name: "Done", exact: true });
  await expect(edit.or(done)).toBeVisible();
  if (await edit.count()) await edit.click();
  await expect(done).toBeVisible();
}

test("attach a creator to a work, then re-role and remove it", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // core-loop imports Dune, so this work exists by the time this spec runs.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);

  await openEdit(page);
  try {
    await page.getByLabel("Add a creator").fill("E2E Test Illustrator");
    await page.getByLabel("Role of the new creator").selectOption("illustrator");
    await page.getByLabel("Add a creator").press("Enter");

    const row = page.locator("section li", { hasText: "E2E Test Illustrator" });
    await expect(row).toBeVisible();
    await expect(row.locator("select")).toHaveValue("illustrator");

    await row.locator("select").selectOption("colorist");
    const rerolled = page.locator("section li", { hasText: "E2E Test Illustrator" });
    await expect(rerolled.locator("select")).toHaveValue("colorist");
    // The menu shows the new role at once; the Remove button names it only after the save, and removes that role.
    await expect(rerolled.getByRole("button", { name: "Remove E2E Test Illustrator, colorist" })).toBeVisible();
  } finally {
    // Remove it again: this spec runs before releases.spec.ts on a shared database, and a
    // stray creator on Dune Messiah would change what seriesAuthors returns for Dune Chronicles,
    // poisoning the rest of this run. Cleanup in finally so removal happens regardless of
    // assertion failures above.
    try {
      const rerolled = page.locator("section li", { hasText: "E2E Test Illustrator" });
      await rerolled.getByRole("button", { name: /^Remove/ }).click();
    } catch {
      // Cleanup-only failure (e.g. the row never existed because the Add step above failed) —
      // don't let it mask the original assertion error from the try block above.
    }
  }
  await expect(page.locator("li", { hasText: "E2E Test Illustrator" })).toHaveCount(0);
});

test("merge one creator into another", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Create two creators this spec owns, by attaching them to a work it also owns, so the
  // merge cannot disturb the Dune data that releases.spec.ts depends on later in this run.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);
  const workUrl = page.url();

  await openEdit(page);
  for (const name of ["Merge Keeper", "Merge Absorbed"]) {
    await page.getByLabel("Add a creator").fill(name);
    await page.getByLabel("Add a creator").press("Enter");
    await expect(page.locator("section li", { hasText: name })).toBeVisible();
  }

  try {
    await page.locator("li", { hasText: "Merge Keeper" }).locator("a").first().click();
    await page.waitForURL(/\/creators\/\d+/);

    page.once("dialog", (d) => d.accept());
    // "Merge Absorbed" only ever gets the one credit added above, so its option label is
    // deterministically "Merge Absorbed — 1 work". selectOption's `label` matcher only
    // accepts a plain string (not a RegExp), so match the exact label text.
    await page.selectOption('select[aria-label="Creator to absorb"]', { label: "Merge Absorbed — 1 work" });
    await page.click("button:has-text('Merge into this creator')");

    await expect(page.getByRole("heading", { name: "Merge Keeper" })).toBeVisible();
    await expect(page.locator("text=Dune Messiah")).toBeVisible();
    await expect(page.locator("div.fixed[aria-live=polite]")).toContainText('Merged creator "Merge Absorbed" into "Merge Keeper"');

    // The above two assertions hold even under a no-op merge (we're already on Merge
    // Keeper's page, and it was already credited on Dune Messiah by the loop above) — assert
    // the merge actually happened: the absorbed creator is gone as a merge candidate, and its
    // credit collapsed into the survivor's rather than surviving alongside it.
    await expect(
      page.locator('select[aria-label="Creator to absorb"] option', { hasText: "Merge Absorbed" }),
    ).toHaveCount(0);

    await page.goto(workUrl);
    await expect(page.locator("section li", { hasText: "Merge Absorbed" })).toHaveCount(0);
    await expect(page.locator("section li", { hasText: "Merge Keeper" })).toHaveCount(1);

    // Undone from its page, the absorbed creator opens again and both are credited as before.
    await page.goto("/undo");
    await page.getByRole("button", { name: 'Undo: Merged creator "Merge Absorbed" into "Merge Keeper"' }).click();
    await expect(page.getByRole("heading", { name: "Merge Absorbed" })).toBeVisible();
    await page.goto(workUrl);
    for (const name of ["Merge Keeper", "Merge Absorbed"]) await expect(page.locator("li", { hasText: name })).toHaveCount(1);
  } finally {
    // Leave the work as this spec found it: releases.spec.ts runs later in the same shared
    // database and seriesAuthors reads creator names straight from it.
    try {
      await page.goto(workUrl);
      await openEdit(page);
      for (const name of ["Merge Keeper", "Merge Absorbed"]) {
        const row = page.locator("section li", { hasText: name });
        if (await row.count()) await row.getByRole("button", { name: /^Remove/ }).click();
      }
    } catch {
      // Cleanup-only failure must not replace the real assertion error above.
    }
  }

  for (const name of ["Merge Keeper", "Merge Absorbed"]) await expect(page.locator("li", { hasText: name })).toHaveCount(0);
});

test("renaming to a taken name says so and offers to merge into the other creator", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Two creators this spec owns, removed again below for the specs that share this database.
  await page.goto("/?q=dune messiah");
  await page.click("table >> text=Dune Messiah");
  await page.waitForURL(/\/works\/\d+/);
  const workUrl = page.url();
  await openEdit(page);
  for (const name of ["Rename Keeper", "Rename Double"]) {
    await page.getByLabel("Add a creator").fill(name);
    await page.getByLabel("Add a creator").press("Enter");
    await expect(page.locator("section li", { hasText: name })).toBeVisible();
  }

  try {
    await page.locator("li", { hasText: "Rename Double" }).locator("a").first().click();
    await page.waitForURL(/\/creators\/\d+/);
    await page.fill('input[name="name"]', "rename keeper");
    await page.getByRole("button", { name: "Rename", exact: true }).click();

    const alert = page.getByRole("alert").filter({ hasText: 'Another creator is already called "Rename Keeper".' });
    await expect(alert).toBeVisible();
    await expect(page.getByRole("heading", { name: "Rename Double" })).toBeVisible();
    await expect(page.locator('input[name="name"]')).toHaveValue("rename keeper");

    page.once("dialog", (d) => d.accept());
    await alert.getByRole("button", { name: "Merge Rename Double into them" }).click();
    await expect(page.getByRole("heading", { name: "Rename Keeper" })).toBeVisible();
    // The box belongs to the creator now on screen, not to the rename that was refused.
    await expect(page.locator('input[name="name"]')).toHaveValue("Rename Keeper");
    await expect(page.getByRole("alert")).toHaveCount(0);

    await page.goto(workUrl);
    await expect(page.locator("section li", { hasText: "Rename Double" })).toHaveCount(0);
  } finally {
    try {
      await page.goto(workUrl);
      await openEdit(page);
      for (const name of ["Rename Keeper", "Rename Double"]) {
        const row = page.locator("section li", { hasText: name });
        if (await row.count()) await row.getByRole("button", { name: /^Remove/ }).click();
      }
    } catch {
      // Cleanup-only failure must not replace the real assertion error above.
    }
  }
  await expect(page.locator("li", { hasText: "Rename Keeper" })).toHaveCount(0);
});

test("follow an author, see them listed, then archive", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  // Frank Herbert exists by now because core-loop.spec.ts imports Dune, and core-loop is the
  // only spec that runs before this file. Steven Brust is created by series-pickers.spec.ts,
  // which runs LATER -- hence Herbert, matching the other tests in this file.
  // Deliberately no "check for new releases" here: a creator follow on Herbert would enqueue
  // "God Emperor of Dune" under a second group, and releases.spec.ts asserts on exactly one
  // row with that title. The creator-headed inbox group is covered by the route test instead.
  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Herbert");
  await page.click("button:has-text('Search')");
  const row = page.getByRole("link", { name: "Frank Herbert", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);
  const creatorUrl = page.url();

  try {
    await page.click("button:has-text('Follow')");
    await expect(page.locator("button", { hasText: "Archive" })).toBeVisible();

    await page.goto("/creators?follow=active");
    await expect(page.locator("tr", { hasText: "Frank Herbert" })).toBeVisible();
  } finally {
    try {
      await page.goto(creatorUrl);
      await page.click("button:has-text('Archive')");
    } catch {
      // Cleanup-only failure must not replace a real assertion error above.
    }
  }

  // An archived follow still exists, so the control offers "Resume watching" -- not "Follow",
  // which appears only when no follow row exists. This also proves the cleanup actually ran.
  await expect(page.locator("button", { hasText: "Resume watching" })).toBeVisible();
});

test("pull an author's backlist, filter it, and dismiss a row", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.click("nav >> text=Creators");
  await page.waitForURL(/\/creators/);
  await page.fill('input[name="q"]', "Herbert");
  await page.click("button:has-text('Search')");
  const row = page.getByRole("link", { name: "Frank Herbert", exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await page.waitForURL(/\/creators\/\d+/);

  await page.click("button:has-text('Find their backlist')");
  await expect(page.getByRole("button", { name: "Dismiss selected" })).toBeVisible();

  // The filter narrows by title. "God Emperor of Dune" is the one duneBook still unowned by
  // the time this file runs -- core-loop.spec.ts already added the other three.
  await page.fill('input[name="backlistQ"]', "god emperor");
  await page.click("button:has-text('Filter backlist')");
  const target = page.locator("li", { hasText: "God Emperor of Dune" });
  await expect(target).toBeVisible();
  await expect(target.locator("select")).toHaveValue("want_to_read");

  // Select all counts what is on screen, and unticking a row counts it back out.
  const all = page.getByLabel(/^Select all \d+ by Frank Herbert$/);
  await all.check();
  await expect(page.getByRole("button", { name: "Add 1 selected as want to read" })).toBeVisible();
  await all.uncheck();
  await expect(page.getByRole("button", { name: "Add selected as want to read" })).toBeVisible();

  await target.locator('input[type="checkbox"]').check();
  await page.click("button:has-text('Dismiss 1 selected')");
  await expect(page.locator("li", { hasText: "God Emperor of Dune" })).toHaveCount(0);

  // Still "Resume watching", not "Archive": pulling a backlist deliberately does NOT reactivate
  // a follow you archived (checkCreatorNow only creates one when absent). If that ever changes,
  // this assertion is the thing that should notice.
  await expect(page.locator("button", { hasText: "Resume watching" })).toBeVisible();
});
