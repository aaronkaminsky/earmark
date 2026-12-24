import { expect, test } from "@playwright/test";
import { openSection } from "./manage";

// Reserved fixture series (app/providers/fixture.server.ts): Tales Saga, a main series, three short
// stories, a collection (Tales Collected, imported here) and an "Untitled" placeholder.
const jsonl = '{"title":"Tales Collected / Tales Testauthor.","authors":["Testauthor, Tales."],"isbns":["9780000000349"],"series":["Tales Saga ; bk. 2.5."]}';

test("Contents: tick stories a collection holds, and they nest under it", async ({ page }) => {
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

  await page.goto("/?q=tales");
  await page.click("table >> text=Tales Saga");
  await page.waitForURL(/\/series\/\d+/);
  await openSection(page, "Hardcover");
  await page.getByRole("button", { name: "Match now" }).click();
  await page.getByRole("button", { name: "Load Hardcover comparison" }).click();

  const table = page.getByRole("region", { name: "Compared with Hardcover" });
  const hidden = table.locator("details", { hasText: "Show 1 hidden" });
  await hidden.locator("summary").click();
  await expect(hidden).toContainText("Untitled — placeholder");

  const stories = table.locator("div.mb-4", { has: page.getByRole("heading", { name: /Short stories & novellas/ }) });
  await expect(stories.getByRole("heading")).toContainText("1/4");
  // The checklist lists story titles inside the collection's row, so find a row by its Hardcover title cell.
  const row = (title: string) => stories.locator("tbody > tr").filter({ has: page.locator("td:nth-child(3)", { hasText: new RegExp(`^${title}`) }) });
  await expect(row("Tale Gamma")).toContainText("not in library");
  const collected = row("Tales Collected");
  const contentsButton = collected.getByRole("button", { name: /^Contents…/ });
  const openContents = async () => {
    await collected.getByLabel("Actions for Tales Collected").click();
    await contentsButton.click();
    await expect(dialog).toBeVisible();
  };
  const dialog = page.getByRole("dialog", { name: "What's in Tales Collected?" });
  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveText("Contents… (0)");

  // The checklist opens as a dialog over the page, and the menu closes behind it.
  await contentsButton.click();
  await expect(dialog).toBeVisible();
  await expect(collected.locator("details[data-row-menu]")).not.toHaveAttribute("open", /.*/);
  await dialog.getByLabel(/Tale Gamma/).check();
  await dialog.getByLabel(/Tale Alpha/).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(collected.getByLabel("Actions for Tales Collected")).toBeFocused();

  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveText("Contents… (2)");
  await expect(stories.locator("tbody > tr").locator("td:nth-child(3)")).toHaveText([/^Tale Beta/, /^Tales Collected/, /^Tale Alpha/, /^Tale Gamma/]);
  await expect(row("Tale Alpha")).toContainText("in Tales Collected");
  await expect(row("Tale Gamma")).toContainText("in Tales Collected");
  await expect(row("Tale Beta")).toContainText("not in library");
  await expect(stories.getByRole("heading")).toContainText("2/3");

  // The book's own page lists them, and its link comes back here with the dialog open.
  await collected.getByRole("link", { name: "Tales Collected" }).click();
  await page.waitForURL(/\/works\/\d+/);
  const held = page.locator("section", { has: page.getByRole("heading", { name: "What's in it" }) });
  await expect(held.locator("li")).toHaveText([/Tale Alpha/, /Tale Gamma/]);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await held.getByRole("link", { name: "Pick from Tales Saga" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/Tale Alpha/)).toBeChecked();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  const foldToggle = collected.getByRole("button", { name: /stories$/ });
  await expect(foldToggle).toHaveText("▾ 2 stories");
  await foldToggle.click();
  await expect(foldToggle).toHaveText("▸ 2 stories");
  await expect(row("Tale Alpha")).toHaveCount(0);
  await expect(row("Tale Beta")).toHaveCount(1);
  await foldToggle.click();
  await expect(foldToggle).toHaveText("▾ 2 stories");
  await expect(row("Tale Alpha")).toHaveCount(1);

  // The user's sequence: add a typed story, save, reopen (listed ticked, add fields empty), then remove it.
  const field = (label: string) => dialog.getByLabel(label);
  const save = () => dialog.getByRole("button", { name: "Save", exact: true }).click();
  const typedItem = () => dialog.locator("label", { hasText: "Tale Typed" });
  await openContents();
  await field("New story number").fill("2.7");
  await field("New story title").fill("Tale Typed");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(typedItem()).toContainText("not in Hardcover's list");
  await expect(typedItem().getByRole("checkbox")).toBeChecked();
  await expect(field("New story title")).toHaveValue("");
  await expect(field("New story number")).toHaveValue("");
  await field("New story title").fill("tale typed");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(typedItem()).toHaveCount(1);
  await save();
  await expect(dialog).toBeHidden();
  await expect(row("Tale Typed")).toContainText("not in Hardcover's list");

  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveText("Contents… (3)");
  await contentsButton.click();
  await expect(typedItem()).toHaveCount(1);
  await expect(typedItem().getByRole("checkbox")).toBeChecked();
  await expect(dialog.locator("label", { hasText: "Remove Tale Typed" })).toHaveCount(0);
  await expect(field("New story title")).toHaveValue("");
  await expect(field("New story number")).toHaveValue("");

  await typedItem().getByRole("checkbox").uncheck();
  await field("New story title").fill("Leftover Text");
  await field("New story number").fill("9");
  await save();
  await expect(dialog.getByText("Remove Tale Typed? It isn't in Hardcover's list, so it will be gone, not just unticked.")).toBeVisible();
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByRole("button", { name: "Remove and save" })).toHaveCount(0);
  await save();
  await dialog.getByRole("button", { name: "Remove and save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row("Tale Typed")).toHaveCount(0);
  await expect(row("Leftover Text")).toHaveCount(0);

  await openContents();
  await expect(typedItem()).toHaveCount(0);
  await expect(dialog.locator("label", { hasText: "Leftover Text" })).toHaveCount(0);
  await expect(field("New story title")).toHaveValue("");
  await expect(field("New story number")).toHaveValue("");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(collected.getByLabel("Actions for Tales Collected")).toBeFocused();
  await page.reload();
  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveText("Contents… (2)");
  await expect(row("Tale Typed")).toHaveCount(0);
  await collected.getByLabel("Actions for Tales Collected").click();

  // Cancel, Escape and the backdrop ask before throwing changes away.
  await openContents();
  await dialog.getByLabel(/Tale Beta/).check();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog.getByText("Discard your changes?")).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(dialog.getByLabel(/Tale Beta/)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog.getByText("Discard your changes?")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/Tale Beta/)).toBeChecked();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await dialog.click({ position: { x: -5, y: -5 }, force: true });
  await expect(dialog.getByText("Discard your changes?")).toBeVisible();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toBeHidden();
  await expect(row("Tale Beta")).toContainText("not in library");
  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveText("Contents… (2)");
  await contentsButton.click();
  await expect(dialog.getByLabel(/Tale Beta/)).not.toBeChecked();

  // Unchanged: Escape closes at once, and the backdrop too.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(collected.getByLabel("Actions for Tales Collected")).toBeFocused();

  // Hardcover flags this one as a collection; Not a collection overrides that, and Treat as a collection brings it back.
  await collected.getByLabel("Actions for Tales Collected").click();
  await collected.getByRole("button", { name: "Not a collection" }).click();
  await expect(row("Tale Alpha")).toContainText("not in library");
  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveCount(0);
  await collected.getByRole("button", { name: "Treat as a collection" }).click();
  await expect(row("Tale Alpha")).toContainText("in Tales Collected");
  await collected.getByLabel("Actions for Tales Collected").click();
  await expect(contentsButton).toHaveText("Contents… (2)");
  await collected.getByLabel("Actions for Tales Collected").click();

  // A story made a library book from the collection's page is finished with it, from here too, and one Undo restores both.
  const setStatus = async (status: string) => {
    await collected.getByLabel("Actions for Tales Collected").click();
    await collected.getByLabel("Change status of Tales Collected").selectOption(status);
    await collected.getByRole("button", { name: "Save status of Tales Collected" }).click();
  };
  await setStatus("want_to_read");
  await expect(stories.getByRole("heading")).toContainText("0/3");
  await collected.getByRole("link", { name: "Tales Collected" }).click();
  await held.getByRole("button", { name: "Add Tale Alpha to library" }).click();
  await expect(page.getByText("Tale Alpha added to your library", { exact: true })).toBeVisible();
  await expect(held.locator("li").filter({ hasText: "Tale Alpha" })).toContainText("Want to read");
  await held.getByRole("link", { name: "Pick from Tales Saga" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await setStatus("read");
  await expect(page.getByText("Marked Read, with 1 story in it")).toBeVisible();
  await expect(stories.getByRole("heading")).toContainText("2/3");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Undone")).toBeVisible();
  await expect(stories.getByRole("heading")).toContainText("0/3");

  // Saving keeps the page where it was: no scroll to the top.
  await page.setViewportSize({ width: 1000, height: 300 });
  await collected.getByLabel("Actions for Tales Collected").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 120));
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(100);
  await collected.getByLabel("Actions for Tales Collected").click();
  await contentsButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(collected.getByLabel("Actions for Tales Collected")).toBeFocused();
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(5);

  // A save the server refuses surfaces its message. Here the series loses its match, so the comparison
  // (and the dialog with it) goes away and the page shows the message; the in-dialog path for a refusal
  // that leaves the comparison in place is covered by the compareErrorFrom unit test.
  await collected.getByLabel("Actions for Tales Collected").click();
  await contentsButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Tale Alpha/).uncheck();
  const unlinked = await page.request.post(page.url(), { form: { intent: "hardcover_unlink" } });
  expect(unlinked.ok()).toBe(true);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "This series is not matched on Hardcover." })).toBeVisible();
  await expect(dialog).toBeHidden();
});
