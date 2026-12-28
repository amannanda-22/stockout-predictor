/** Takes the README screenshots from a running copy: npx tsx scripts/screenshots.ts [address] [folder] */
import { chromium, type Page } from "@playwright/test";

const base = process.argv[2] ?? "http://127.0.0.1:8787";
const folder = process.argv[3] ?? "docs/screenshots";
const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : undefined });

type Shot = { name: string; path: string; theme?: "dark" | "light"; phone?: boolean; full?: boolean; before?: (page: Page) => Promise<unknown> };
const shots: Shot[] = [
  { name: "landing", path: "/" },
  { name: "overview", path: "/app" },
  { name: "overview-light", path: "/app", theme: "light" },
  { name: "product", path: "/app/inventory?product=20712" },
  { name: "forecast", path: "/app/forecast" },
  { name: "reorder", path: "/app/reorder", before: (p) => p.locator("button[aria-expanded]").filter({ hasText: "risk of running out" }).first().click() },
  { name: "segments", path: "/app/segments" },
  { name: "assistant", path: `/app/assistant?ask=${encodeURIComponent("Draft a purchase order for Aldermoor Textiles")}`, before: (p) => p.getByRole("article").waitFor() },
  { name: "models", path: "/app/models" },
  { name: "data", path: "/app/data" },
  { name: "phone-landing", path: "/", phone: true },
  { name: "phone-inventory", path: "/app/inventory", phone: true },
  ...(process.argv.includes("--full") ? ["", "app", "app/forecast", "app/models", "app/data", "app/reorder?tab=scenario"].flatMap((p): Shot[] => [
    { name: `full-${p.replace(/\W/g, "-") || "landing"}`, path: `/${p}`, full: true }, { name: `full-phone-${p.replace(/\W/g, "-") || "landing"}`, path: `/${p}`, full: true, phone: true },
  ]) : []),
];

const take = async ({ name, path, theme = "dark", phone, full, before }: Shot) => {
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1, reducedMotion: "reduce" });
  await context.addInitScript((value) => localStorage.setItem("theme", value), theme);
  const page = await context.newPage();
  await page.goto(base + path, { waitUntil: "networkidle" });
  await before?.(page);
  if (full) {
    // Sections draw themselves when they come into view.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 600) {
      await page.evaluate((top) => scrollTo(0, top), y);
      await page.waitForTimeout(80);
    }
    await page.evaluate(() => scrollTo(0, 0));
  }
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${folder}/${name}.png`, fullPage: full });
  await context.close();
};
for (let i = 0; i < shots.length; i += 4) await Promise.all(shots.slice(i, i + 4).map(take));
await browser.close();
console.log(`${shots.length} screenshots saved in ${folder}`);
