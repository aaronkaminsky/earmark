import { expect, test } from "@playwright/test";

test("login → scan → review → add", async ({ page }) => {
  await page.goto("/");
  await page.fill('input[name="password"]', "e2e-password");
  await page.click("button[type=submit]");
  await page.waitForURL("/");

  await page.goto("/add");
  await page.click("text=Scan a photo");
  await page.waitForURL("/scan");

  // Before a photo, no estimate and no way to spend money.
  // Scoped to main: the nav's "Log out" button is also type=submit.
  await expect(page.locator("main button[type=submit]")).toBeDisabled();

  // A 3000px canvas, so the browser genuinely has to resize it down to 2576.
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 3000;
    canvas.height = 2000;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#777";
    ctx.fillRect(0, 0, 3000, 2000);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), "image/jpeg", 0.9),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "shelf.jpg", { type: "image/jpeg" }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  // The resize reports its result and the estimates stop reading "—".
  await expect(page.locator("body")).toContainText("2576 × 1717");
  await expect(page.locator("main button[type=submit]")).toBeEnabled();

  await page.click("main button[type=submit]");
  await page.waitForURL(/\/scan\/\d+\?status=read/);

  await expect(page.locator("h1")).toContainText("Scan #");
  await expect(page.locator("body")).toContainText("Ready to add");
  await expect(page.locator("body")).toContainText("No match");
  // the fixture's unresolvable spine offers a search instead of a dead end
  await expect(page.locator("a", { hasText: "Search for it" }).first()).toBeVisible();

  const dune = page.locator("li", { hasText: "Dune" }).first();
  await dune.locator("select").selectOption("want_to_read");

  await page.click("button:has-text('Add books')");
  await expect(page.locator("body")).toContainText("Added");

  await page.goto("/?q=dune");
  await expect(page.locator("table")).toContainText("Dune");
});
