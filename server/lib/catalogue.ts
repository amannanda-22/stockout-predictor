/** Loads the current pipeline run into memory and turns it into reorder decisions. */
import type { Scenario, Settings } from "../../shared/schemas.ts";
import { DEFAULT_SETTINGS, type ProductRow } from "../../shared/schemas.ts";
import { analytics, type AnalyticsDatabase } from "./analytics-store.ts";
import { addDays, daysBetween, longDay } from "../../shared/dates.ts";
import type { Series } from "./features.ts";
import type { ForecastPoint } from "./forecast.ts";
import { decide, type Decision, type Inbound, type Item, type Policy } from "../../shared/inventory.ts";
import type { PortableModel } from "./trees.ts";
import { gunzipSync } from "node:zlib";

export interface OpenOrder {
  id: string;
  sku: string;
  quantity: number;
  expected: string;
  source: "supplier" | "workspace";
}

export interface CatalogueItem {
  sku: string;
  name: string;
  category: string;
  supplierId: string;
  supplier: string;
  leadTimeMean: number;
  leadTimeSd: number;
  ordersReceived: number;
  unitPrice: number;
  packSize: number;
  moq: number;
  firstSale: string;
  onHand: number;
  model: string;
  reason: string;
  historyDays: number;
  sigmaDay: number;
  backtestWape: number | null;
  forecast: ForecastPoint[];
  inbound: OpenOrder[];
  spark: number[];
}

interface Calibration {
  gamma: number;
  interval_factor: number;
}

export interface Catalogue {
  db: AnalyticsDatabase;
  runId: number;
  businessDate: string;
  generatedAt: string;
  modelVersion: string;
  trainedThrough: string;
  calibration: Calibration;
  items: Map<string, CatalogueItem>;
  suppliers: { id: string; name: string }[];
}

let cached: Catalogue | undefined;
let modelCache: { id: string; model: PortableModel } | undefined;
const segmentCache = new Map<string, Map<string, Segment>>();

export async function catalogue(): Promise<Catalogue> {
  const db = await analytics();
  if (cached?.db === db) return cached;
  const run = db.one<{ id: number; business_date: string; finished_at: string; model_version_id: string; trained_through: string; calibration: string }>(
    `SELECT r.id, r.business_date, r.finished_at, r.model_version_id, m.trained_through, m.calibration
     FROM pipeline_runs r JOIN model_versions m ON m.id = r.model_version_id
     WHERE r.status = 'success' ORDER BY r.id DESC LIMIT 1`,
  );
  if (!run) throw new Error("The database holds no successful pipeline run. Run: python seed_data.py");

  const items = new Map<string, CatalogueItem>();
  type Row = Omit<CatalogueItem, "forecast" | "inbound" | "spark">;
  const rows = db.all<Row>(
    `SELECT p.sku, p.name, p.category, p.supplier_id AS supplierId, s.name AS supplier, s.lead_time_mean AS leadTimeMean,
       s.lead_time_sd AS leadTimeSd, s.orders_received AS ordersReceived, p.unit_price AS unitPrice, p.pack_size AS packSize, p.moq,
       p.first_sale AS firstSale, i.on_hand AS onHand, f.model, f.reason, f.history_days AS historyDays, f.sigma_day AS sigmaDay,
       f.backtest_wape_28 AS backtestWape
     FROM products p
     JOIN suppliers s ON s.id = p.supplier_id
     JOIN inventory_snapshots i ON i.sku = p.sku AND i.date = :date
     JOIN forecast_profiles f ON f.sku = p.sku AND f.run_id = :run
     ORDER BY p.sku`,
    { date: run.business_date, run: run.id },
  );
  for (const row of rows) items.set(row.sku, { ...row, forecast: [], inbound: [], spark: Array.from({ length: 28 }, () => 0) });

  for (const point of db.all<ForecastPoint & { sku: string }>(
    "SELECT sku, target_date AS date, horizon, mean, low, high FROM forecasts WHERE run_id = :run ORDER BY sku, horizon",
    { run: run.id },
  )) {
    const { sku, ...rest } = point;
    items.get(sku)!.forecast.push(rest);
  }
  for (const order of db.all<Omit<OpenOrder, "source">>(
    `SELECT o.id, i.sku, i.quantity, o.expected_on AS expected FROM purchase_orders o
     JOIN purchase_order_items i ON i.purchase_order_id = o.id WHERE o.status = 'open' ORDER BY o.expected_on`,
  )) items.get(order.sku)!.inbound.push({ ...order, source: "supplier" });
  const sparkStart = addDays(run.business_date, -27);
  for (const sale of db.all<{ sku: string; date: string; units: number }>(
    "SELECT sku, date, units FROM sales_history WHERE date >= :start", { start: sparkStart },
  )) items.get(sale.sku)!.spark[daysBetween(sparkStart, sale.date)] = sale.units;

  segmentCache.clear();
  cached = {
    db,
    runId: run.id,
    businessDate: run.business_date,
    generatedAt: run.finished_at,
    modelVersion: run.model_version_id,
    trainedThrough: run.trained_through,
    calibration: JSON.parse(run.calibration) as Calibration,
    items,
    suppliers: db.all("SELECT id, name FROM suppliers ORDER BY name"),
  };
  return cached;
}

export function portableModel(data: Catalogue): PortableModel {
  if (modelCache?.id !== data.modelVersion) {
    const row = data.db.one<{ artifact: Uint8Array }>("SELECT artifact FROM model_versions WHERE id = :id", { id: data.modelVersion });
    const { text: _text, ...model } = JSON.parse(gunzipSync(row!.artifact).toString("utf8")) as PortableModel & { text: unknown };
    modelCache = { id: data.modelVersion, model };
  }
  return modelCache.model;
}

const CATEGORY_ORDER = [
  "Christmas", "Bags", "Candles & Lighting", "Kitchen & Dining", "Storage & Tins", "Party & Gift Wrap", "Stationery & Craft",
  "Toys & Kids", "Clocks & Signs", "Garden & Outdoor", "Home Decor", "General Merchandise",
];

/** Daily arrays for live inference, from the first day in the database to the business date. */
export function salesSeries(data: Catalogue, sku: string): Series {
  const start = data.db.one<{ day: string }>("SELECT MIN(date) AS day FROM sales_history")!.day;
  const length = daysBetween(start, data.businessDate) + 1;
  const units = Array.from({ length }, () => 0);
  const price = Array.from({ length }, () => NaN);
  let first = length;
  for (const sale of data.db.all<{ date: string; units: number; price: number }>(
    "SELECT date, units, price FROM sales_history WHERE sku = :sku ORDER BY date", { sku },
  )) {
    const index = daysBetween(start, sale.date);
    units[index] = sale.units;
    price[index] = sale.price;
    first = Math.min(first, index);
  }
  units.fill(NaN, 0, first);
  for (let i = 1; i < length; i++) if (Number.isNaN(price[i]!)) price[i] = price[i - 1]!;
  const market = Array.from({ length }, () => 0);
  for (const day of data.db.all<{ date: string; units: number }>("SELECT date, SUM(units) AS units FROM sales_history GROUP BY date"))
    market[daysBetween(start, day.date)] = day.units;
  return { start, units, price, market, categoryCode: CATEGORY_ORDER.indexOf(data.items.get(sku)!.category) };
}

export interface Segment {
  abc: "A" | "B" | "C";
  xyz: "X" | "Y" | "Z";
  cv: number | null;
  salesValue: number;
}

export function segments(data: Catalogue, settings: Settings): Map<string, Segment> {
  const key = [settings.abcFirst, settings.abcSecond, settings.xyzFirst, settings.xyzSecond].join();
  const known = segmentCache.get(key);
  if (known) return known;
  const date = data.businessDate;
  const xyz = new Map(
    data.db
      .named<{ sku: string; cv: number | null; xyz: Segment["xyz"] }>("xyz_segmentation", {
        business_date: date, first_threshold: settings.xyzFirst, second_threshold: settings.xyzSecond,
      })
      .map((row) => [row.sku, row]),
  );
  const result = new Map<string, Segment>();
  for (const row of data.db.named<{ sku: string; sales_value: number; abc: Segment["abc"] }>("abc_segmentation", {
    business_date: date, first_threshold: settings.abcFirst, second_threshold: settings.abcSecond,
  })) result.set(row.sku, { abc: row.abc, xyz: xyz.get(row.sku)?.xyz ?? "Z", cv: xyz.get(row.sku)?.cv ?? null, salesValue: row.sales_value });
  segmentCache.set(key, result);
  return result;
}

export const NO_CHANGE: Scenario = { demandFactor: 1, leadTimeExtra: 0, inboundDelay: 0 };

export function policyFor(settings: Settings, scenario: Scenario = NO_CHANGE): Policy {
  return {
    serviceLevel: scenario.serviceLevel ?? settings.serviceLevel,
    coverDays: scenario.coverDays ?? settings.coverDays,
    demandFactor: scenario.demandFactor,
    leadTimeExtra: scenario.leadTimeExtra,
  };
}

export function decideFor(
  data: Catalogue, item: CatalogueItem, settings: Settings = DEFAULT_SETTINGS, extra: OpenOrder[] = [], scenario: Scenario = NO_CHANGE,
): Decision {
  const inbound: Inbound[] = [...item.inbound, ...extra.filter((o) => o.sku === item.sku)].map((o) => ({
    quantity: o.quantity,
    daysUntil: Math.max(daysBetween(data.businessDate, o.expected), 1) + scenario.inboundDelay,
  }));
  const input: Item = {
    onHand: item.onHand, forecast: item.forecast.map((p) => p.mean), sigmaDay: item.sigmaDay, gamma: data.calibration.gamma,
    leadTimeMean: item.leadTimeMean, leadTimeSd: item.leadTimeSd, moq: item.moq, packSize: item.packSize, inbound,
  };
  return decide(input, policyFor(settings, scenario));
}

export function toRow(
  data: Catalogue, item: CatalogueItem, settings: Settings, extra: OpenOrder[] = [], scenario: Scenario = NO_CHANGE,
): ProductRow {
  const d = decideFor(data, item, settings, extra, scenario);
  const segment = segments(data, settings).get(item.sku)!;
  const forecast28 = item.forecast.reduce((sum, p) => sum + p.mean, 0) * scenario.demandFactor;
  const next = [...item.inbound, ...extra.filter((o) => o.sku === item.sku)].map((o) => o.expected).sort()[0] ?? null;
  return {
    sku: item.sku, name: item.name, category: item.category, supplierId: item.supplierId, supplier: item.supplier,
    unitPrice: item.unitPrice, packSize: item.packSize, moq: item.moq, onHand: item.onHand, incoming: d.inboundQuantity,
    incomingDate: next, stockValue: item.onHand * item.unitPrice, dailyDemand: forecast28 / 28, forecast28, model: item.model,
    leadTimeDays: d.leadTimeDays, leadTimeDemand: d.leadTimeDemand, safetyStock: d.safetyStock, reorderPoint: d.reorderPoint,
    targetLevel: d.targetLevel, orderQuantity: d.orderQuantity, daysOfCover: d.daysOfCover,
    stockoutDate: d.stockoutDay === null ? null : addDays(data.businessDate, d.stockoutDay),
    stockoutProbability: d.stockoutProbability, exposure: d.expectedShortfall * item.unitPrice,
    orderBy: d.orderInDays === null ? null : addDays(data.businessDate, d.orderInDays),
    status: d.status, overstocked: d.overstocked, abc: segment.abc, xyz: segment.xyz, cv: segment.cv, salesValue: segment.salesValue,
    spark: item.spark,
  };
}

const count = (value: number) => Math.round(value).toLocaleString("en-GB");
const percent = (value: number) => (value > 0.99 ? "over 99%" : value < 0.01 ? "under 1%" : `${Math.round(value * 100)}%`);

/** Plain-language reason for a recommendation, assembled from the numbers behind it. */
export function explain(row: ProductRow, settings: Settings): string {
  const service = `${Number((settings.serviceLevel * 100).toFixed(1))}%`;
  const incoming = row.incoming > 0 ? ` plus ${count(row.incoming)} on order` : "";
  const need = `The ${row.leadTimeDays}-day lead time should use ${count(row.leadTimeDemand)} units, and ${count(row.safetyStock)} more cover uncertainty at ${service} service, so the reorder point is ${count(row.reorderPoint)}.`;
  if (row.forecast28 < 0.5) return `Almost no demand is forecast, so ${count(row.onHand)} units in stock are enough.`;
  if (row.orderQuantity > 0)
    return `${count(row.onHand)} in stock${incoming} is at or below the reorder point. ${need} Ordering ${count(row.orderQuantity)} covers the lead time and the next ${settings.coverDays} days, rounded up to packs of ${row.packSize}. The chance of running out before a new order lands is ${percent(row.stockoutProbability)}.`;
  if (row.status === "critical")
    return `There is a ${percent(row.stockoutProbability)} chance of running out before the ${count(row.incoming)} units already on order arrive. Another order would not land sooner, so chase the open one.`;
  if (row.status === "watch")
    return `${count(row.onHand)} in stock${incoming} is still above the reorder point of ${count(row.reorderPoint)}, but close.${row.orderBy ? ` Expect to order by ${longDay(row.orderBy)}.` : ""}`;
  if (row.overstocked) return `${count(row.onHand)} units is ${count(row.daysOfCover ?? 0)} days of demand. No order is needed.`;
  return `${count(row.onHand)} in stock${incoming} is above the reorder point of ${count(row.reorderPoint)}. ${row.orderBy ? `The next order is expected around ${longDay(row.orderBy)}.` : "No order is needed."}`;
}
