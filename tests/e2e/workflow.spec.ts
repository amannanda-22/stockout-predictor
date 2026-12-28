import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { watchErrors } from "./helpers.ts";

test("recommendation to approved purchase order, by hand", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/app/reorder");
  const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: "Approve" }) }).first();
  const quantity = row.getByRole("textbox", { name: /^Quantity of/ });
  const name = (await quantity.getAttribute("aria-label"))!.replace("Quantity of ", "");
  await quantity.fill("321");
  await row.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText(`Approved 321 of ${name}`)).toBeVisible();

  await page.getByRole("button", { name: "Create purchase order drafts" }).click();
  await expect(page).toHaveURL(/tab=orders/);
  const order = page.getByRole("article").first();
  await expect(order).toContainText("Waiting for your decision");
  await order.getByLabel("Note").fill("Deliver to the back door");
  await order.getByRole("button", { name: "Approve order" }).click();
  await expect(order).toContainText("Approved");

  // It survives a reload, exports and prints.
  await page.reload();
  await expect(order).toContainText("Deliver to the back door");
  const saved = page.waitForEvent("download");
  await order.getByRole("button", { name: "CSV" }).click();
  const csv = await readFile((await (await saved).path())!, "utf8");
  expect(csv).toContain("321");
  await order.getByRole("link", { name: "Print" }).click();
  await expect(page.getByRole("heading", { name: /^Purchase order/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: "321" }).first()).toBeVisible();

  await page.goto("/app/reorder?tab=history");
  await expect(page.getByRole("main").getByRole("listitem")).not.toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the assistant prepares an order and waits for approval", async ({ page }) => {
  await page.goto("/app/assistant");
  await page.getByLabel("Ask about your inventory").fill("Draft a purchase order for Aldermoor Textiles");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Preparing a purchase order draft")).toBeVisible();
  const order = page.getByRole("article");
  await expect(order).toContainText("Aldermoor Textiles");
  await expect(page.getByLabel("Ask about your inventory")).toBeDisabled();

  // Leaving does not approve anything.
  await page.goto("/app/reorder?tab=orders");
  await expect(page.getByRole("article").first()).toContainText("Waiting for your decision");
  await page.getByRole("article").first().getByRole("button", { name: "Reject" }).click();
  await expect(page.getByRole("article").first()).toContainText("Rejected");
});

test("approving inside the conversation finishes it", async ({ page }) => {
  await page.goto("/app/assistant?ask=" + encodeURIComponent("Draft a purchase order for Aldermoor Textiles"));
  const field = page.getByRole("article").getByRole("textbox", { name: /^Quantity of/ }).first();
  await field.fill("240");
  await page.getByRole("button", { name: "Approve order" }).click();
  await expect(page.getByText(/incoming stock/)).toBeVisible();
  await expect(page.getByLabel("Ask about your inventory")).toBeEnabled();
});

test("decisions are private to one browser", async ({ page, browser, baseURL }) => {
  await page.goto("/app/reorder");
  await page.getByRole("button", { name: "Approve", exact: true }).first().click();
  await expect(page.getByText("1 approved")).toBeVisible();
  const other = await (await browser.newContext({ baseURL })).newPage();
  await other.goto("/app/reorder");
  await expect(other.getByRole("button", { name: /^Approved 0/ })).toBeVisible();
  await other.context().close();
});

test("the inventory table searches, filters, sorts and pages", async ({ page }) => {
  await page.goto("/app/inventory");
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const first = await rows.first().textContent();
  await page.getByRole("button", { name: /next/i }).click();
  await expect(rows.first()).not.toHaveText(first!);
  await page.getByPlaceholder("Name, code or supplier").fill("lunch bag");
  await expect(rows.first()).toContainText(/lunch bag/i);
  await page.getByPlaceholder("Name, code or supplier").fill("zzzz");
  await expect(page.getByText(/No products/i)).toBeVisible();
  await page.goto("/app/inventory?status=critical");
  await expect(rows.first()).toContainText("Critical");
  await rows.first().getByRole("button").first().click();
  await expect(page.getByRole("dialog")).toContainText("How much to order");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the model runs on request and agrees with the stored forecast", async ({ page }) => {
  await page.goto("/app/forecast");
  const total = page.locator("dl").first().locator("dd").first();
  const stored = await total.textContent();
  await page.getByRole("button", { name: "Run the model now" }).click();
  await expect(page.getByText(/decision trees in [\d.]+ ms/)).toBeVisible();
  await expect(total).toHaveText(stored!);
});

test("a scenario changes the plan and settings are kept", async ({ page }) => {
  await page.goto("/app/reorder?tab=scenario");
  const units = page.locator("dl > div").nth(2).locator("dd");
  await expect(units.nth(1)).toContainText("today");
  await page.getByRole("button", { name: "Demand down 25%" }).click();
  const number = (text: string | null) => Number(text!.replace(/\D/g, ""));
  await expect.poll(async () => number(await units.nth(0).textContent()) < number(await units.nth(1).textContent())).toBe(true);

  await page.goto("/app/settings");
  await page.getByRole("slider", { name: "Service level" }).fill("0.99");
  await page.getByRole("button", { name: "Save rules" }).click();
  await expect(page.getByText("Settings saved")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("slider", { name: "Service level" })).toHaveValue("0.99");
});

test("search and the ABC/XYZ matrix lead to products", async ({ page }) => {
  await page.goto("/app/segments");
  await page.getByRole("button", { name: /^Class CZ/ }).click();
  await expect(page.getByRole("heading", { name: /^Class CZ: \d+ products/ })).toBeVisible();
  await page.getByRole("combobox", { name: /search/i }).fill("cakestand");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("Regency Cakestand");
});

test("API reference and its schema are served", async ({ page, request }) => {
  await page.goto("/api/docs");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const schema = await (await request.get("/api/openapi.json")).json();
  expect(Object.keys(schema.paths).length).toBeGreaterThan(20);
});
