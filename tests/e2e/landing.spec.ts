import { expect, test } from "@playwright/test";
import { watchErrors } from "./helpers.ts";

test("the landing page leads into the dashboard", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Your Next Reorder\s*Should Never Be\s*a Guess\./);
  await expect(page.getByText("Demonstration data:")).toBeVisible();
  const slider = page.getByRole("slider", { name: /order date/i });
  await expect(slider).toBeVisible();

  await page.getByRole("link", { name: "View Live Demo" }).click();
  await expect(page).toHaveURL(/\/app\/inventory\?product=/);
  await expect(page.getByRole("dialog")).toBeVisible();

  await page.goto("/");
  await page.getByRole("link", { name: "Explore Inventory Intelligence" }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/\d+ products? should be ordered today/);
  expect(errors).toEqual([]);
});

test("moving the order date changes what happens on the shelf", async ({ page }) => {
  await page.goto("/");
  const slider = page.getByRole("slider", { name: /order date/i });
  await slider.focus();
  await page.keyboard.press("Home");
  const early = await slider.getAttribute("aria-valuetext");
  await expect(page.getByText("The shelf never runs empty.")).toBeVisible();
  await page.keyboard.press("End");
  expect(await slider.getAttribute("aria-valuetext")).not.toBe(early);
  await expect(page.getByText(/The shelf is empty for \d+ days?/)).toBeVisible();
});

test("the replenishment sliders recalculate the order", async ({ page }) => {
  await page.goto("/");
  const demand = page.getByRole("slider", { name: "Demand" });
  await demand.scrollIntoViewIfNeeded();
  await expect(page.getByText("This is today's recommendation.")).toBeVisible();
  await demand.fill("1.6");
  await expect(page.getByText(/Today's recommendation is [\d,]+\./)).toBeVisible();
});

test("the landing assistant answers from the live API", async ({ page }) => {
  await page.goto("/");
  const ask = page.getByRole("button", { name: "Which products should I reorder this week?" });
  await ask.scrollIntoViewIfNeeded();
  await ask.click();
  await expect(page.getByText(/products should be ordered now/)).toBeVisible();
  await expect(page.getByText(/No language model was used|Written by Claude/)).toBeVisible();
});
