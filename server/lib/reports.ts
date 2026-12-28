/** Read-only views assembled from the pipeline database. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { ModelReport, Overview, PipelineReport, ProductDetail, ProductRow, ReportResult, Scenario, Segments, Simulation } from "../../shared/schemas.ts";
import { addDays, daysBetween } from "../../shared/dates.ts";
import { sortProducts } from "../../shared/products.ts";
import { decideFor, explain, portableModel, salesSeries, toRow, type Catalogue } from "./catalogue.ts";
import { namedSql } from "./analytics-store.ts";
import { HttpError } from "./errors.ts";
import { predict } from "./forecast.ts";
import type { Workspace } from "./workspace.ts";

export const rowsFor = (data: Catalogue, workspace: Workspace): ProductRow[] =>
  [...data.items.values()].map((item) => toRow(data, item, workspace.settings, workspace.openOrders));

const total = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((sum, row) => sum + pick(row), 0);

export function insight<T>(data: Catalogue, key: string): T {
  const row = data.db.one<{ payload: string }>("SELECT payload FROM insights WHERE key = :key", { key });
  if (!row) throw new HttpError(404, "not_found", `The pipeline has not stored "${key}" yet`);
  return JSON.parse(row.payload) as T;
}

/**
 * Forecast against what then happened: takes the oldest stored run, at most 28
 * days back, and compares its product totals with sales since.
 */
function liveAccuracy(data: Catalogue): ModelReport["live"] & { runId: number | null } {
  const run = data.db.one<{ id: number; date: string }>(
    `SELECT id, business_date AS date FROM pipeline_runs
     WHERE status = 'success' AND business_date >= date(:today, '-28 days') AND business_date < :today
       AND id IN (SELECT DISTINCT run_id FROM forecasts) ORDER BY business_date, id DESC LIMIT 1`,
    { today: data.businessDate },
  );
  if (!run) return { wape: null, days: 0, since: null, biasPercent: null, runId: null };
  const pairs = data.db.all<{ forecast: number; actual: number }>(
    `SELECT f.sku, SUM(f.mean) AS forecast, COALESCE((SELECT SUM(units) FROM sales_history s
       WHERE s.sku = f.sku AND s.date > :since AND s.date <= :today), 0) AS actual
     FROM forecasts f WHERE f.run_id = :run AND f.target_date <= :today GROUP BY f.sku`,
    { run: run.id, since: run.date, today: data.businessDate },
  );
  const actual = total(pairs, (p) => p.actual);
  const days = daysBetween(run.date, data.businessDate);
  if (!actual) return { wape: null, days, since: run.date, biasPercent: null, runId: run.id };
  return {
    wape: total(pairs, (p) => Math.abs(p.forecast - p.actual)) / actual,
    biasPercent: (100 * (total(pairs, (p) => p.forecast) - actual)) / actual,
    days, since: run.date, runId: run.id,
  };
}

export function overview(data: Catalogue, workspace: Workspace, pending: number): Overview {
  const rows = rowsFor(data, workspace);
  const today = data.businessDate;
  const live = liveAccuracy(data);
  const start = addDays(today, -55);
  const actual = new Map(
    data.db.all<{ date: string; units: number }>("SELECT date, SUM(units) AS units FROM sales_history WHERE date >= :start GROUP BY date", { start })
      .map((r) => [r.date, r.units]),
  );
  const forecast = new Map<string, number>();
  if (live.runId)
    for (const r of data.db.all<{ date: string; units: number }>(
      "SELECT target_date AS date, SUM(mean) AS units FROM forecasts WHERE run_id = :run AND target_date <= :today GROUP BY target_date", { run: live.runId, today },
    )) forecast.set(r.date, r.units);
  for (const item of data.items.values())
    for (const p of item.forecast) forecast.set(p.date, (forecast.get(p.date) ?? 0) + p.mean);
  const categories = new Map<string, { value: number; units: number }>();
  for (const r of rows) {
    const c = categories.get(r.category) ?? { value: 0, units: 0 };
    categories.set(r.category, { value: c.value + r.stockValue, units: c.units + r.onHand });
  }
  const count = (status: string) => rows.filter((r) => r.status === status).length;
  const urgent = sortProducts(rows.filter((r) => r.status === "critical" || r.status === "reorder"), "risk", "asc");
  const metrics = insight<ModelReport["metrics"]>(data, "metrics");
  return {
    businessDate: today,
    products: rows.length,
    units: total(rows, (r) => r.onHand),
    stockValue: total(rows, (r) => r.stockValue),
    atRisk: rows.filter((r) => r.status !== "healthy").length,
    toReorder: rows.filter((r) => r.orderQuantity > 0).length,
    exposure: total(rows, (r) => r.exposure),
    overstocked: rows.filter((r) => r.overstocked).length,
    pending,
    accuracy: { backtest: 1 - metrics.models.LightGBM!.totals["28"]!.wape, live: live.wape === null ? null : 1 - live.wape, liveDays: live.days },
    health: { critical: count("critical"), reorder: count("reorder"), watch: count("watch"), healthy: count("healthy") },
    trend: Array.from({ length: 84 }, (_, i) => {
      const date = addDays(start, i);
      return { date, actual: date <= today ? (actual.get(date) ?? 0) : null, forecast: forecast.get(date) ?? null };
    }),
    valueByCategory: [...categories].map(([category, c]) => ({ category, ...c })).sort((a, b) => b.value - a.value),
    urgent: urgent.slice(0, 8),
    upcoming: rows.filter((r) => r.stockoutDate !== null && r.stockoutDate <= addDays(today, 28))
      .sort((a, b) => a.stockoutDate!.localeCompare(b.stockoutDate!) || b.exposure - a.exposure).slice(0, 12),
  };
}

type BacktestRow = ProductDetail["backtest"][number];
let backtests: Map<string, BacktestRow[]> | undefined;

/** The last walk-forward fold per product, read from the published evaluation file. */
function backtest(sku: string): BacktestRow[] {
  if (!backtests) {
    backtests = new Map();
    const lines = gunzipSync(readFileSync(join(process.cwd(), "artifacts", "backtest.csv.gz"))).toString("utf8").trim().split("\n").slice(1);
    const latest = lines.reduce((max, line) => (line.slice(0, 10) > max ? line.slice(0, 10) : max), "");
    for (const line of lines) {
      const [origin, code, date, ...values] = line.trim().split(",") as [string, string, string, ...string[]];
      if (origin !== latest) continue;
      const [actual, lightgbm, prophet, weekdayAverage, seasonalNaive] = values.map(Number) as [number, number, number, number, number];
      const rows = backtests.get(code) ?? [];
      rows.push({ date, actual, lightgbm, prophet, weekdayAverage, seasonalNaive });
      backtests.set(code, rows);
    }
  }
  return backtests.get(sku) ?? [];
}

export function productDetail(data: Catalogue, workspace: Workspace, sku: string): ProductDetail {
  const item = data.items.get(sku);
  if (!item) throw new HttpError(404, "not_found", `No product has the code ${sku}`);
  const row = toRow(data, item, workspace.settings, workspace.openOrders);
  const start = addDays(data.businessDate, -119);
  const sold = new Map(
    data.db.all<{ date: string; units: number }>("SELECT date, units FROM sales_history WHERE sku = :sku AND date >= :start", { sku, start }).map((s) => [s.date, s.units]),
  );
  const inbound = [...item.inbound, ...workspace.openOrders.filter((o) => o.sku === sku)].sort((a, b) => a.expected.localeCompare(b.expected));
  return {
    businessDate: data.businessDate,
    product: row,
    rationale: explain(row, workspace.settings),
    inputs: {
      onHand: item.onHand, forecast: item.forecast.map((p) => p.mean), sigmaDay: item.sigmaDay, gamma: data.calibration.gamma, leadTimeMean: item.leadTimeMean,
      leadTimeSd: item.leadTimeSd, moq: item.moq, packSize: item.packSize,
      inbound: inbound.map((o) => ({ quantity: o.quantity, daysUntil: Math.max(daysBetween(data.businessDate, o.expected), 1) })),
    },
    forecast: item.forecast,
    history: Array.from({ length: 120 }, (_, i) => addDays(start, i)).filter((d) => d >= item.firstSale).map((date) => ({ date, value: sold.get(date) ?? 0 })),
    stock: data.db.all("SELECT date, on_hand AS onHand, received, unmet_demand AS unmet FROM inventory_snapshots WHERE sku = :sku AND date >= :start ORDER BY date", {
      sku, start: addDays(data.businessDate, -89),
    }),
    inbound: inbound.map(({ sku: _sku, ...o }) => o),
    supplier: { name: item.supplier, leadTimeMean: item.leadTimeMean, leadTimeSd: item.leadTimeSd, ordersReceived: item.ordersReceived },
    profile: {
      model: item.model, reason: item.reason, historyDays: item.historyDays, sigmaDay: item.sigmaDay, gamma: data.calibration.gamma,
      leadTimeSigma: decideFor(data, item, workspace.settings, workspace.openOrders).leadTimeSigma, backtestWape: item.backtestWape, generatedAt: data.generatedAt,
    },
    backtest: backtest(sku),
  };
}

export function salesHistory(data: Catalogue, sku: string, days: number) {
  if (!data.items.has(sku)) throw new HttpError(404, "not_found", `No product has the code ${sku}`);
  return {
    sku,
    items: data.db.all<{ date: string; units: number; revenue: number; orders: number }>(
      "SELECT date, units, revenue, orders FROM sales_history WHERE sku = :sku AND date > :start ORDER BY date", { sku, start: addDays(data.businessDate, -days) },
    ),
  };
}

/** Runs the model now, in this process, instead of reading the stored forecast. */
export function forecastNow(data: Catalogue, sku: string) {
  if (!data.items.has(sku)) throw new HttpError(404, "not_found", `No product has the code ${sku}`);
  const model = portableModel(data);
  const started = performance.now();
  const points = predict(model, salesSeries(data, sku), data.calibration.interval_factor);
  return {
    sku, modelVersion: data.modelVersion, trainedThrough: data.trainedThrough, trees: model.mean.length + model.low.length + model.high.length,
    milliseconds: Math.round((performance.now() - started) * 10) / 10, points, total: total(points, (p) => p.mean),
  };
}

export function segmentMatrix(data: Catalogue, workspace: Workspace): Segments {
  const rows = rowsFor(data, workspace);
  const sales = total(rows, (r) => r.salesValue);
  const { abcFirst, abcSecond, xyzFirst, xyzSecond } = workspace.settings;
  return {
    businessDate: data.businessDate,
    thresholds: { abcFirst, abcSecond, xyzFirst, xyzSecond },
    cells: (["A", "B", "C"] as const).flatMap((abc) =>
      (["X", "Y", "Z"] as const).map((xyz) => {
        const cell = rows.filter((r) => r.abc === abc && r.xyz === xyz);
        const measured = cell.filter((r) => r.cv !== null);
        return {
          abc, xyz, products: cell.length, salesValue: total(cell, (r) => r.salesValue), salesShare: total(cell, (r) => r.salesValue) / sales,
          stockValue: total(cell, (r) => r.stockValue), averageCv: measured.length ? total(measured, (r) => r.cv!) / measured.length : null,
          toReorder: cell.filter((r) => r.orderQuantity > 0).length,
        };
      })),
  };
}

export function simulate(data: Catalogue, workspace: Workspace, scenario: Scenario): Simulation {
  const before = rowsFor(data, workspace);
  const after = [...data.items.values()].map((item) => toRow(data, item, workspace.settings, workspace.openOrders, scenario));
  const summarise = (rows: ProductRow[]) => ({
    toReorder: rows.filter((r) => r.orderQuantity > 0).length, critical: rows.filter((r) => r.status === "critical").length,
    units: total(rows, (r) => r.orderQuantity), safetyStock: total(rows, (r) => r.safetyStock),
  });
  const pick = ({ status, orderQuantity, reorderPoint, safetyStock, stockoutProbability, stockoutDate }: ProductRow) =>
    ({ status, orderQuantity, reorderPoint, safetyStock, stockoutProbability, stockoutDate });
  return {
    baseline: summarise(before),
    scenario: summarise(after),
    items: after.map((row, i) => ({ sku: row.sku, name: row.name, supplier: row.supplier, before: pick(before[i]!), after: pick(row) }))
      .filter((r) => r.before.orderQuantity > 0 || r.after.orderQuantity > 0 || r.before.status !== r.after.status)
      .sort((a, b) => Math.abs(b.after.orderQuantity - b.before.orderQuantity) - Math.abs(a.after.orderQuantity - a.before.orderQuantity)),
  };
}

export function models(data: Catalogue): ModelReport {
  const versions = data.db.all<ModelReport["versions"][number] & { algorithm: string }>(
    `SELECT id, algorithm, trained_through AS trainedThrough, training_rows AS trainingRows, created_at AS createdAt
     FROM model_versions ORDER BY trained_through DESC, created_at DESC`,
  );
  const { runId: _runId, ...live } = liveAccuracy(data);
  const mix = new Map<string, { model: string; reason: string; products: number }>();
  for (const item of data.items.values()) {
    const reason = item.model === "LightGBM" ? "Enough history for the trained model" : "Too little history: average of recent weekdays";
    const entry = mix.get(item.model) ?? { model: item.model, reason, products: 0 };
    mix.set(item.model, { ...entry, products: entry.products + 1 });
  }
  return {
    current: versions.find((v) => v.id === data.modelVersion)!,
    versions: versions.map(({ algorithm: _algorithm, ...v }) => v),
    live, mix: [...mix.values()], metrics: insight(data, "metrics"),
  };
}

export const REPOSITORY = "https://github.com/amannanda-22/stockout-predictor";

export function pipeline(data: Catalogue): PipelineReport {
  const runs = data.db.all<Record<string, string | number | null>>("SELECT * FROM pipeline_runs ORDER BY id DESC LIMIT 30").map((r) => {
    const validation = JSON.parse(String(r.validation ?? "null")) as { rows_checked: number; checks: PipelineReport["runs"][number]["checks"] } | null;
    return {
      id: Number(r.id), startedAt: String(r.started_at), finishedAt: r.finished_at as string | null, businessDate: String(r.business_date), trigger: String(r.trigger),
      status: String(r.status), model: r.model_version_id as string | null, message: r.message as string | null,
      steps: JSON.parse(String(r.steps ?? "[]")) as PipelineReport["runs"][number]["steps"], checks: validation?.checks ?? [], rowsChecked: validation?.rows_checked ?? 0,
    };
  });
  return {
    control: process.env.PIPELINE_CONTROL === "local" ? "local" : "github",
    workflowUrl: `${REPOSITORY}/actions/workflows/daily-forecast.yml`,
    lastScheduled: data.db.one<{ at: string | null }>("SELECT MAX(finished_at) AS at FROM pipeline_runs WHERE trigger = 'schedule' AND status = 'success'")?.at ?? null,
    dataOrigin: data.db.origin,
    runs,
  };
}

export const REPORTS: Record<string, string> = {
  product_demand: "Demand, last 28 days against the 28 before",
  weekly_sales: "Weekly sales with a moving average",
  top_revenue_products: "Best sellers by revenue",
  inventory_turnover: "Inventory turnover",
  stockout_history: "Stock-out history",
  supplier_lead_times: "Supplier lead times",
  pending_purchase_orders: "Open purchase orders",
  abc_segmentation: "ABC classes",
  xyz_segmentation: "XYZ classes",
};

export function runReport(data: Catalogue, workspace: Workspace, name: string): ReportResult {
  const title = REPORTS[name];
  if (!title) throw new HttpError(404, "not_found", `There is no report called ${name}`);
  const sql = namedSql(name);
  const { abcFirst, abcSecond, xyzFirst, xyzSecond } = workspace.settings;
  const parameters = {
    ...(sql.includes(":business_date") ? { business_date: data.businessDate } : {}),
    ...(name === "abc_segmentation" ? { first_threshold: abcFirst, second_threshold: abcSecond } : {}),
    ...(name === "xyz_segmentation" ? { first_threshold: xyzFirst, second_threshold: xyzSecond } : {}),
  };
  const started = performance.now();
  const rows = data.db.all<ReportResult["rows"][number]>(sql, parameters);
  return { name, title, sql, columns: Object.keys(rows[0] ?? {}), rows, milliseconds: Math.round((performance.now() - started) * 10) / 10 };
}
