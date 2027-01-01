import { expect, test } from "@playwright/test";

test("login → scan → review → add", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/add");
  await page.click("text=Scan a photo");
  await page.waitForURL("/scan");
  // The address changes just before the page does, and the Add page has submit buttons of its own.
  await expect(page.getByRole("heading", { name: "Scan", level: 1 })).toBeVisible();

  // Before a photo, no estimate and no way to spend money.
  // Scoped to main: the nav's "Log out" button is also type=submit.
  await expect(page.locator("main button[type=submit]")).toBeDisabled();

  // Both routes to a photo stay reachable: Android Chrome gives the camera only
  // with `capture`, and an existing photo only without it.
  await expect(page.locator('main input[type="file"][capture="environment"]')).toHaveCount(1);
  await expect(page.locator('main input[type="file"]:not([capture])')).toHaveCount(1);

  const pickFile = (selector: string, width: number, height: number) =>
    page.evaluate(
      async ({ selector, width, height }) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#777";
        ctx.fillRect(0, 0, width, height);
        const blob = await new Promise<Blob>((resolve) =>
          canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.9),
        );
        const transfer = new DataTransfer();
        transfer.items.add(new File([blob], "shelf.jpg", { type: "image/jpeg" }));
        const input = document.querySelector(selector) as HTMLInputElement;
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      },
      { selector, width, height },
    );

  // Every preview made has to be let go, or the photos stay in memory until the tab closes.
  await page.evaluate(() => {
    const w = window as unknown as { previews: Set<string> };
    w.previews = new Set();
    const [create, revoke] = [URL.createObjectURL.bind(URL), URL.revokeObjectURL.bind(URL)];
    URL.createObjectURL = (o: Blob) => { const url = create(o); if (o.type === "image/jpeg") w.previews.add(url); return url; };
    URL.revokeObjectURL = (url: string) => { w.previews.delete(url); revoke(url); };
  });
  const previews = () => page.evaluate(() => (window as unknown as { previews: Set<string> }).previews.size);

  // Choosing an existing photo drives the preview, not just the camera input.
  await pickFile('main input[type="file"]:not([capture])', 1200, 800);
  await expect(page.locator("main button[type=submit]")).toBeEnabled();

  expect(await previews()).toBe(1);

  // A 3000px canvas, so the browser genuinely has to resize it down to 2576.
  await pickFile('main input[type="file"][capture="environment"]', 3000, 2000);

  // The resize reports its result and the estimates stop reading "—".
  await expect(page.locator("body")).toContainText("2576 × 1717");
  expect(await previews()).toBe(1);
  await expect(page.locator("main button[type=submit]")).toBeEnabled();

  await page.click("main button[type=submit]");
  await page.waitForURL(/\/scan\/\d+\?status=read/);
  await expect(page.getByRole("heading", { name: /^Scan #/ })).toBeVisible();
  expect(await previews()).toBe(0);

  await expect(page.locator("h1")).toContainText("Scan #");
  await expect(page.locator("body")).toContainText("Ready to add");
  await expect(page.locator("body")).toContainText("No match");
  // The spine nothing matched can be searched for from its own row. Enter searches there; it must not send the
  // whole list, whose ticks and choices stay as they were.
  const missed = page.locator("li", { hasText: "A Book Nobody Stocks" });
  const jhereg = page.getByRole("checkbox", { name: "Add Jhereg" });
  await jhereg.uncheck();
  await missed.getByRole("button", { name: "Search for A Book Nobody Stocks" }).click();
  await missed.getByLabel("Title").fill("God Emperor of Dune");
  await missed.getByLabel("Title").press("Enter");
  await expect(missed.getByRole("button", { name: /^Link to God Emperor of Dune/ })).toBeVisible();
  await expect(jhereg).not.toBeChecked();
  await jhereg.check();
  await page.screenshot({ path: "test-results/scan-find.png", fullPage: true });

  // On a phone, the sticky "Add books" bar must sit above the fixed tab bar, not under it.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 412, height: 500 });
  const addBox = await page.locator("button:has-text('Add books')").boundingBox();
  const tabsBox = await page.locator("nav[aria-label=Tabs]").boundingBox();
  expect(addBox!.y + addBox!.height).toBeLessThanOrEqual(tabsBox!.y);
  await page.setViewportSize(desktop);

  // Walking away before reviewing leaves the scan listed on Tidy up, linking back to its review.
  const reviewUrl = page.url();
  const batchPath = new URL(reviewUrl).pathname;
  await page.goto("/tidy");
  const waiting = page.locator("details", { has: page.locator("h2", { hasText: "Scans waiting for review" }) });
  await expect(waiting.locator(`a[href="${batchPath}"]`)).toBeVisible();
  await waiting.locator(`a[href="${batchPath}"]`).click();
  await page.waitForURL(new RegExp(`${batchPath}`));

  const dune = page.locator("li", { hasText: "Dune" }).first();
  await dune.locator("select").selectOption("want_to_read");

  await page.click("button:has-text('Add books')");
  await expect(page.locator("body")).toContainText("Added");

  // The unmatched spine is still open, so the scan still waits; "Done with this scan" clears it.
  await page.goto("/tidy");
  await expect(waiting.locator(`a[href="${batchPath}"]`)).toBeVisible();
  await waiting.locator(`a[href="${batchPath}"]`).click();
  await page.click("button:has-text('Done with this scan')");
  await expect(page.locator("button:has-text('Done with this scan')")).toHaveCount(0);

  // A book nobody has can still be added, by hand, even once set aside. The row stays put and says so.
  await missed.getByRole("button", { name: "Search for A Book Nobody Stocks" }).click();
  await missed.getByRole("button", { name: "Search", exact: true }).click();
  await expect(missed.getByRole("status")).toContainText("Nothing found");
  await expect(missed.getByLabel("Add as").locator("option")).toHaveText(["Read", "In progress", "Want to read", "Abandoned"]);
  await page.setViewportSize({ width: 412, height: 800 });
  await missed.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(412);
  await page.screenshot({ path: "test-results/scan-find-phone.png" });
  await page.setViewportSize(desktop);
  await missed.getByRole("button", { name: /by hand$/ }).click();
  await expect(missed.getByRole("status")).toContainText("Added to your library.");
  await expect(page.locator("section", { hasText: "Set aside" }).locator("li", { hasText: "A Book Nobody Stocks" })).toBeVisible();
  await missed.getByRole("link", { name: "Open it" }).click();
  await expect(page.locator("h1")).toContainText("A Book Nobody Stocks");
  await page.goto("/tidy");
  await expect(waiting.locator(`a[href="${batchPath}"]`)).toHaveCount(0);

  await page.goto("/?q=dune");
  await expect(page.locator("table")).toContainText("Dune");
});
