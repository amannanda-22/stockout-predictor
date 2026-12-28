import { expect, test } from "@playwright/test";
import { expectAccessible, expectNoSidewaysScroll, watchErrors } from "./helpers.ts";

const PAGES: [string, RegExp][] = [
  ["/", /Your Next Reorder/], ["/app", /ordered today/], ["/app/inventory", /Inventory Monitor/], ["/app/forecast", /Demand Forecast/], ["/app/reorder", /Reorder Recommendations/],
  ["/app/reorder?tab=scenario", /Reorder Recommendations/], ["/app/segments", /ABC\/XYZ Analysis/], ["/app/assistant", /AI Inventory Assistant/], ["/app/models", /Model Intelligence/],
  ["/app/data", /Data Management/], ["/app/settings", /Settings/],
];

for (const theme of ["dark", "light"] as const) {
  for (const [path, heading] of PAGES) {
    test(`${path} in ${theme}: loads, fits and is accessible`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(page.locator(".skeleton, [aria-busy=true]")).toHaveCount(0);
      await expect(page.getByText("This could not be loaded")).toHaveCount(0);
      await expectNoSidewaysScroll(page);
      await expectAccessible(page);
      expect(errors).toEqual([]);
    });
  }
}

test("every page is reachable from the menu", async ({ page, isMobile }) => {
  await page.goto("/app");
  for (const name of ["Inventory Monitor", "Demand Forecast", "Reorder Recommendations", "ABC/XYZ Analysis", "AI Inventory Assistant", "Model Intelligence", "Data Management", "Settings"]) {
    if (isMobile) await page.getByRole("button", { name: /menu/i }).click();
    await page.getByRole("link", { name, exact: true }).first().click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  }
});

test("an unknown address gets a way back", async ({ page }) => {
  await page.goto("/nothing-here");
  await expect(page.getByRole("link").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});
