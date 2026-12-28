import { describe, expect, it } from "vitest";
import * as s from "../../shared/schemas.ts";
import { visitor } from "./client.ts";

const guest = visitor(null);

describe("read endpoints match their published schemas", () => {
  it.each([
    ["/health", s.healthSchema], ["/overview", s.overviewSchema], ["/products", s.productList], ["/segments", s.segmentsSchema],
    ["/recommendations", s.recommendationList], ["/models", s.modelReport], ["/pipeline", s.pipelineReport], ["/insights", s.insightsSchema],
    ["/reports", s.reportList], ["/purchase-orders", s.draftOrderList], ["/history", s.historyList], ["/settings", s.settingsSchema],
  ] as const)("%s", async (path, schema) => {
    const response = await guest.send("GET", path);
    expect(response.status).toBe(200);
    expect(schema.safeParse(await response.json()).error?.issues ?? []).toEqual([]);
  });

  it("product detail", async () => {
    const { items } = await guest.json("GET", "/products?pageSize=3");
    for (const item of items) s.productDetail.parse(await guest.json("GET", `/products/${item.sku}`));
  });

  it("every SQL report returns rows", async () => {
    const { reports } = await guest.json("GET", "/reports");
    expect(reports).toHaveLength(9);
    for (const r of reports) {
      const result = s.reportResult.parse(await guest.json("GET", `/reports/${r.name}`));
      expect(result.rows.length, r.name).toBeGreaterThan(0);
    }
  });

  it("lists every route in the OpenAPI document and renders the docs page", async () => {
    const api = await guest.json("GET", "/openapi.json");
    expect(Object.keys(api.paths)).toEqual(expect.arrayContaining(["/api/products/{sku}", "/api/simulate", "/api/assistant/resume"]));
    expect(await (await guest.send("GET", "/docs")).text()).toContain("/api/purchase-orders/{id}/decision");
  });
});

describe("products", () => {
  it("filters, sorts and pages", async () => {
    const page1 = await guest.json("GET", "/products?sort=stockValue&direction=desc&pageSize=10");
    const page2 = await guest.json("GET", "/products?sort=stockValue&direction=desc&pageSize=10&page=2");
    const values = [...page1.items, ...page2.items].map((r: s.ProductRow) => r.stockValue);
    expect(values).toEqual([...values].sort((a, b) => b - a));
    expect(new Set([...page1.items, ...page2.items].map((r: s.ProductRow) => r.sku)).size).toBe(20);
    const bags = await guest.json("GET", "/products?search=bag&status=at_risk&pageSize=200");
    expect(bags.items.every((r: s.ProductRow) => /bag/i.test(`${r.name} ${r.category}`) && r.status !== "healthy")).toBe(true);
  });

  it("agrees with the figures the pipeline stored", async () => {
    const { catalogue } = await import("../../server/lib/catalogue.ts");
    const data = await catalogue();
    const { items } = await guest.json("GET", "/products?pageSize=200");
    const stored = new Map(data.db.all<Record<string, number | string>>("SELECT * FROM reorder_recommendations").map((r) => [r.sku, r]));
    expect(items).toHaveLength(stored.size);
    for (const row of items as s.ProductRow[]) {
      const expected = stored.get(row.sku)!;
      expect(row.orderQuantity, row.sku).toBe(expected.order_quantity);
      expect(row.status, row.sku).toBe(expected.status);
      expect(row.reorderPoint).toBeCloseTo(expected.reorder_point as number, 2);
    }
  });
});

describe("errors", () => {
  it.each([
    ["unknown product", "GET", "/products/NOPE", undefined, 404, "not_found"],
    ["unknown route", "GET", "/nothing", undefined, 404, "not_found"],
    ["bad query", "GET", "/products?page=0", undefined, 422, "invalid"],
    ["unknown report", "GET", "/reports/drop_table", undefined, 404, "not_found"],
    ["out-of-range scenario", "POST", "/simulate", { demandFactor: 99 }, 422, "invalid"],
    ["broken JSON", "POST", "/simulate", "{", 400, "invalid_json"],
    ["write without a workspace", "PUT", "/settings", s.DEFAULT_SETTINGS, 400, "workspace_required"],
  ] as const)("%s", async (_name, method, path, body, status, code) => {
    const response = await guest.send(method, path, body);
    expect(response.status).toBe(status);
    expect(s.errorSchema.parse(await response.json()).error.code).toBe(code);
  });

  it("refuses a workspace that is not a UUID", async () => {
    expect((await visitor("1; DROP TABLE workspaces").send("GET", "/overview")).status).toBe(400);
  });
});

describe("scenarios and settings", () => {
  const run = (body: object) => guest.json<s.Simulation>("POST", "/simulate", body);

  it("changes nothing when nothing changes", async () => {
    const same = await run({});
    expect(same.scenario).toEqual(same.baseline);
  });

  it("asks for more stock when demand, lead time or service level rises", async () => {
    for (const change of [{ demandFactor: 1.4 }, { leadTimeExtra: 10 }, { serviceLevel: 0.99 }]) {
      const { baseline, scenario } = await run(change);
      expect(scenario.units, JSON.stringify(change)).toBeGreaterThan(baseline.units);
      expect(scenario.safetyStock).toBeGreaterThan(baseline.safetyStock);
    }
  });

  it("asks for less when demand falls, and sees more danger when deliveries slip", async () => {
    const drop = await run({ demandFactor: 0.6 });
    expect(drop.scenario.units).toBeLessThan(drop.baseline.units);
    const late = await run({ inboundDelay: 14 });
    expect(late.scenario.critical).toBeGreaterThanOrEqual(late.baseline.critical);
  });

  it("applies saved settings to that visitor only", async () => {
    const me = visitor();
    const before = await me.json("GET", "/overview");
    expect((await me.send("PUT", "/settings", { ...s.DEFAULT_SETTINGS, serviceLevel: 0.99, abcFirst: 0.6 })).status).toBe(200);
    const after = await me.json("GET", "/overview");
    expect(after.toReorder).toBeGreaterThan(before.toReorder);
    expect((await me.json("GET", "/segments")).thresholds.abcFirst).toBe(0.6);
    expect(await visitor().json("GET", "/overview")).toEqual(before);
    expect((await me.send("PUT", "/settings", { ...s.DEFAULT_SETTINGS, abcFirst: 0.9, abcSecond: 0.7 })).status).toBe(422);
  });

  it("runs the model on demand", async () => {
    const { items } = await guest.json("GET", "/products?pageSize=1");
    const live = s.liveForecast.parse(await guest.json("POST", `/forecasts/${items[0].sku}/run`));
    expect(live.points).toHaveLength(28);
    expect(live.trees).toBeGreaterThan(100);
  });
});
