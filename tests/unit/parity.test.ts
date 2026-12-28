/** The TypeScript inference and inventory code must match the Python it was ported from. */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { catalogue, portableModel, salesSeries } from "../../server/lib/catalogue.ts";
import { predict, score } from "../../server/lib/forecast.ts";
import type { PortableModel } from "../../server/lib/trees.ts";
import { addDays, isClosed } from "../../shared/dates.ts";
import { decide, type Item, type Policy } from "../../shared/inventory.ts";

type Json = Record<string, unknown>;
const parity = JSON.parse(readFileSync("artifacts/parity.json", "utf8")) as { as_of: string; models: Json[]; inventory: { item: Json; policy: Json; expected: Json }[] };
const model = JSON.parse(gunzipSync(readFileSync("artifacts/model.json.gz")).toString()) as PortableModel;
const camel = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(camel)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), camel(v)]))
    : value;

describe("inventory rules", () => {
  it.each(parity.inventory.map((c, i) => [i, c] as const))("matches Python on case %i", (_i, c) => {
    const result = decide(camel(c.item) as Item, camel(c.policy) as Policy) as unknown as Json;
    for (const [key, value] of Object.entries(camel(c.expected) as Json)) {
      if (typeof value === "number") expect(result[key], key).toBeCloseTo(value, 4);
      else expect(result[key], key).toEqual(value);
    }
  });
});

/** features holds the rows for `horizons`; mean, low and high hold all 28 days, closed days as 0. */
interface Scored { horizons: number[]; features: (number | null)[][]; mean: number[]; low: number[]; high: number[]; scale: number }

describe("LightGBM trees", () => {
  it("score the exported rows as Python does", () => {
    expect(parity.models.length).toBeGreaterThan(3);
    for (const c of parity.models as unknown as Scored[])
      c.features.forEach((row, i) => {
        if (isClosed(addDays(parity.as_of, c.horizons[i]!))) return;
        const result = score(model, row.map((v) => v ?? NaN), c.scale);
        for (const part of ["mean", "low", "high"] as const) {
          const expected = c[part][c.horizons[i]! - 1]!;
          expect(Math.abs(result[part] - expected), `horizon ${c.horizons[i]} ${part}`).toBeLessThan(1e-9 * Math.max(1, expected));
        }
      });
  });

  it("reproduce the stored forecast of every LightGBM product from raw sales", async () => {
    const data = await catalogue();
    const portable = portableModel(data);
    let compared = 0;
    for (const item of data.items.values()) {
      if (item.model !== "LightGBM") continue;
      const live = predict(portable, salesSeries(data, item.sku), data.calibration.interval_factor);
      live.forEach((p, i) => {
        const stored = item.forecast[i]!;
        expect(p.date).toBe(stored.date);
        for (const part of ["mean", "low", "high"] as const)
          expect(Math.abs(p[part] - stored[part]), `${item.sku} ${p.date} ${part}`).toBeLessThan(0.02 + 1e-3 * stored[part]);
      });
      compared++;
    }
    expect(compared).toBeGreaterThan(100);
  });
});
