// Captures the README screenshots from a running app seeded by scripts/seed-demo.ts:
//
//   BASE_URL=http://localhost:3199 PASSWORD=demo npx tsx scripts/capture-screenshots.ts
//
// Writes PNGs to docs/screenshots/.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const base = process.env.BASE_URL ?? "http://localhost:3000";
const password = process.env.PASSWORD;
if (!password) throw new Error("PASSWORD must be set to the app's login password");
const out = "docs/screenshots";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
try {
  await page.goto(`${base}/login`);
  await page.fill('input[name="password"]', password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${base}/`);

  const shoot = async (path: string, name: string) => {
    await page.goto(`${base}${path}`);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${out}/${name}.png` });
  };
  await shoot("/", "now");
  await shoot("/library", "library");
  await page.goto(`${base}/releases`);
  await page.click("text=Expand all");
  await page.screenshot({ path: `${out}/releases.png` });
  await page.goto(`${base}/series`);
  await page.click("text=The Baker Street Casebooks");
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${out}/series.png` });
  await page.click('a:visible:text("The Thames Cipher")');
  await page.waitForURL(/works/);
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${out}/book.png` });
} finally {
  await browser.close();
}
console.log(`wrote screenshots to ${out}/`);
