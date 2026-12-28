/** The seven tools the assistant can call. Every one reads or writes live application data. */
import { z } from "zod";
import type { DraftOrder, ProductRow, Settings } from "../../shared/schemas.ts";
import { status } from "../../shared/schemas.ts";
import { catalogue, explain, NO_CHANGE, toRow, type Catalogue } from "../lib/catalogue.ts";
import { HttpError } from "../lib/errors.ts";
import { createDrafts, loadWorkspace } from "../lib/workspace.ts";

const filters = {
  skus: z.array(z.string()).max(40).optional().describe("Product codes. Leave out to search the whole catalogue."),
  supplier: z.string().optional().describe("Part of a supplier name"),
  category: z.string().optional().describe("Part of a category name"),
  abc: z.enum(["A", "B", "C"]).optional().describe("Value class: A is the highest sales value"),
  limit: z.number().int().min(1).max(40).optional().describe("Most rows to return. Default 12."),
};
const scenario = {
  demand_factor: z.number().min(0.2).max(3).optional().describe("1.3 means demand is 30% higher than forecast"),
  lead_time_extra_days: z.number().min(0).max(45).optional().describe("Extra days on every supplier lead time"),
  service_level: z.number().min(0.5).max(0.995).optional().describe("Target chance of not running out, e.g. 0.95"),
};

export const toolSchemas = {
  get_inventory_status: {
    description: "Current stock, stock on order, days of cover and status for products. Use for stock levels, overstock and general status questions.",
    schema: z.object({
      ...filters,
      status: status.optional().describe("critical, reorder, watch or healthy"),
      overstocked: z.boolean().optional().describe("Only products with more than 90 days of cover"),
    }),
  },
  get_demand_forecast: {
    description: "28-day demand forecast with an 80% interval and recent sales. Use for questions about future demand or trends.",
    schema: z.object(filters),
  },
  get_stockout_risk: {
    description: "Expected stock-out date and the probability of running out before a new order could arrive, highest risk first.",
    schema: z.object({ ...filters, within_days: z.number().int().min(1).max(60).optional().describe("Only products expected to run out within this many days") }),
  },
  calculate_reorder_quantity: {
    description: "Reorder point, safety stock and recommended order quantity. Can test a scenario such as higher demand or longer lead times and compares it with today.",
    schema: z.object({ ...filters, ...scenario, include_not_needed: z.boolean().optional().describe("Also return products that need no order") }),
  },
  get_abc_xyz_classification: {
    description: "ABC class (sales value) and XYZ class (demand stability; Z is unstable) for products.",
    schema: z.object({ ...filters, xyz: z.enum(["X", "Y", "Z"]).optional() }),
  },
  get_supplier_lead_time: {
    description: "Measured lead time, spread and on-time rate per supplier.",
    schema: z.object({ supplier: filters.supplier }),
  },
  generate_purchase_order_draft: {
    description: "Prepare purchase-order drafts for products and pause for the user to approve, edit or reject them. This never places an order. Use only when the user asks for an order or a draft. Leave quantities out to use the recommended ones.",
    schema: z.object({
      lines: z.array(z.object({ sku: z.string(), quantity: z.number().int().min(1).max(100_000).optional() })).min(1).max(40),
      note: z.string().max(300).optional(),
    }),
  },
} as const;

export type ToolName = keyof typeof toolSchemas;
export const isToolName = (name: string): name is ToolName => Object.hasOwn(toolSchemas, name);

export interface ToolResult {
  /** Sent to the model and stored in the thread. */
  data: unknown;
  /** One line for the activity list, describing what came back. */
  summary: string;
  skus: string[];
  orders?: DraftOrder[];
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits));

export function findProducts(data: Catalogue, rows: ProductRow[], f: { skus?: string[]; supplier?: string; category?: string; abc?: string }) {
  const has = (text: string, part?: string) => !part || text.toLowerCase().includes(part.toLowerCase().trim());
  if (f.skus?.length) {
    const wanted = f.skus.map((s) => s.toUpperCase());
    const unknown = wanted.find((s) => !data.items.has(s));
    if (unknown) throw new HttpError(404, "not_found", `No product has the code ${unknown}`);
    rows = rows.filter((r) => wanted.includes(r.sku));
  }
  return rows.filter((r) => has(r.supplier, f.supplier) && has(r.category, f.category) && (!f.abc || r.abc === f.abc));
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export async function runTool(name: ToolName, input: unknown, workspaceId: string): Promise<ToolResult> {
  const parsed = toolSchemas[name].schema.safeParse(input);
  if (!parsed.success) throw new HttpError(422, "invalid", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const data = await catalogue();
  const workspace = await loadWorkspace(workspaceId, data);
  const settings: Settings = workspace.settings;
  const all = [...data.items.values()].map((item) => toRow(data, item, settings, workspace.openOrders));
  const args = parsed.data as Record<string, never> & { limit?: number };
  const limit = args.limit ?? 12;
  const base = (r: ProductRow) => ({ sku: r.sku, name: r.name, supplier: r.supplier, status: r.status, abc: r.abc, xyz: r.xyz });
  const respond = (rows: ProductRow[], shape: (r: ProductRow) => object, summary: string, extra: object = {}): ToolResult => ({
    data: { business_date: data.businessDate, matching: rows.length, returned: Math.min(rows.length, limit), ...extra, products: rows.slice(0, limit).map((r) => ({ ...base(r), ...shape(r) })) },
    summary,
    skus: rows.slice(0, limit).map((r) => r.sku),
  });

  switch (name) {
    case "get_inventory_status": {
      const f = parsed.data as z.infer<typeof toolSchemas.get_inventory_status.schema>;
      const rows = findProducts(data, all, f)
        .filter((r) => (!f.status || r.status === f.status) && (!f.overstocked || r.overstocked))
        .sort((a, b) => (f.overstocked ? (b.daysOfCover ?? 0) - (a.daysOfCover ?? 0) : b.stockoutProbability - a.stockoutProbability));
      return respond(rows, (r) => ({
        in_stock: r.onHand, on_order: r.incoming, next_delivery: r.incomingDate, days_of_cover: r.daysOfCover === null ? null : round(r.daysOfCover),
        forecast_per_day: round(r.dailyDemand), stock_value_at_selling_price: round(r.stockValue, 2), overstocked: r.overstocked, why: explain(r, settings),
      }), `${plural(rows.length, "product")} matched`);
    }
    case "get_demand_forecast": {
      const rows = findProducts(data, all, parsed.data as z.infer<typeof toolSchemas.get_demand_forecast.schema>).sort((a, b) => b.forecast28 - a.forecast28);
      return respond(rows, (r) => {
        const item = data.items.get(r.sku)!;
        const total = (points: number[]) => round(points.reduce((a, b) => a + b, 0), 0);
        return {
          next_28_days: round(r.forecast28, 0), next_7_days: total(item.forecast.slice(0, 7).map((p) => p.mean)), sold_last_28_days: total(item.spark),
          typical_open_day_interval_80: [Math.min(...item.forecast.filter((p) => p.mean > 0).map((p) => round(p.low))), Math.max(...item.forecast.map((p) => round(p.high)))],
          model: r.model, variability_cv: r.cv === null ? null : round(r.cv, 2),
        };
      }, `28-day forecast for ${plural(rows.length, "product")}`);
    }
    case "get_stockout_risk": {
      const f = parsed.data as z.infer<typeof toolSchemas.get_stockout_risk.schema>;
      const latest = f.within_days ? new Date(Date.parse(data.businessDate) + f.within_days * 86_400_000).toISOString().slice(0, 10) : null;
      const rows = findProducts(data, all, f)
        .filter((r) => (latest ? r.stockoutDate !== null && r.stockoutDate <= latest : r.stockoutProbability >= 0.05 || Boolean(f.skus)))
        .sort((a, b) => (latest ? a.stockoutDate!.localeCompare(b.stockoutDate!) : b.stockoutProbability - a.stockoutProbability));
      return respond(rows, (r) => ({
        in_stock: r.onHand, on_order: r.incoming, next_delivery: r.incomingDate, expected_stockout: r.stockoutDate,
        chance_of_running_out_before_new_order: round(r.stockoutProbability, 2), sales_value_at_risk: round(r.exposure, 2), why: explain(r, settings),
      }), latest ? `${plural(rows.length, "product")} expected to run out by ${latest}` : `Risk measured for ${plural(rows.length, "product")}`);
    }
    case "calculate_reorder_quantity": {
      const f = parsed.data as z.infer<typeof toolSchemas.calculate_reorder_quantity.schema>;
      const change = { ...NO_CHANGE, demandFactor: f.demand_factor ?? 1, leadTimeExtra: f.lead_time_extra_days ?? 0, serviceLevel: f.service_level };
      const altered = change.demandFactor !== 1 || change.leadTimeExtra > 0 || f.service_level !== undefined;
      const today = new Map(findProducts(data, all, f).map((r) => [r.sku, r]));
      const rows = (altered ? [...today.keys()].map((sku) => toRow(data, data.items.get(sku)!, settings, workspace.openOrders, change)) : [...today.values()])
        .filter((r) => r.orderQuantity > 0 || f.include_not_needed || Boolean(f.skus))
        .sort((a, b) => b.stockoutProbability - a.stockoutProbability || b.exposure - a.exposure);
      const units = rows.reduce((sum, r) => sum + r.orderQuantity, 0);
      const before = [...today.values()].filter((r) => r.orderQuantity > 0);
      const comparison = altered
        ? { today: { products_to_order: before.length, units: before.reduce((s, r) => s + r.orderQuantity, 0) }, scenario: { products_to_order: rows.filter((r) => r.orderQuantity > 0).length, units } }
        : { total_units: units };
      return respond(rows, (r) => ({
        in_stock: r.onHand, on_order: r.incoming, lead_time_days: r.leadTimeDays, demand_over_lead_time: round(r.leadTimeDemand, 0),
        safety_stock: round(r.safetyStock, 0), reorder_point: round(r.reorderPoint, 0), recommended_quantity: r.orderQuantity,
        ...(altered ? { recommended_today: today.get(r.sku)!.orderQuantity } : {}), pack_size: r.packSize, expected_stockout: r.stockoutDate,
        why: explain(r, { ...settings, serviceLevel: f.service_level ?? settings.serviceLevel }),
      }), altered ? `Scenario: ${before.length} products to order today, ${rows.filter((r) => r.orderQuantity > 0).length} under the change` : `${plural(rows.filter((r) => r.orderQuantity > 0).length, "product")} to order, ${units.toLocaleString("en-GB")} units`, comparison);
    }
    case "get_abc_xyz_classification": {
      const f = parsed.data as z.infer<typeof toolSchemas.get_abc_xyz_classification.schema>;
      const rows = findProducts(data, all, f).filter((r) => !f.xyz || r.xyz === f.xyz)
        .sort((a, b) => (f.xyz === "Z" ? (b.cv ?? 0) - (a.cv ?? 0) : b.salesValue - a.salesValue));
      return respond(rows, (r) => ({ sales_value_last_365_days: round(r.salesValue, 0), variability_cv: r.cv === null ? null : round(r.cv, 2), recommended_quantity: r.orderQuantity }),
        `${plural(rows.length, "product")} classified`);
    }
    case "get_supplier_lead_time": {
      const f = parsed.data as z.infer<typeof toolSchemas.get_supplier_lead_time.schema>;
      const suppliers = data.db.named<{ name: string }>("supplier_lead_times", {}).filter((s) => !f.supplier || s.name.toLowerCase().includes(f.supplier.toLowerCase()));
      return { data: { suppliers }, summary: `${plural(suppliers.length, "supplier")} measured`, skus: [] };
    }
    case "generate_purchase_order_draft": {
      const f = parsed.data as z.infer<typeof toolSchemas.generate_purchase_order_draft.schema>;
      const lines = f.lines.map((l) => {
        const row = all.find((r) => r.sku === l.sku.toUpperCase());
        if (!row) throw new HttpError(404, "not_found", `No product has the code ${l.sku}`);
        const quantity = l.quantity ?? row.orderQuantity;
        if (!quantity) throw new HttpError(409, "not_needed", `${row.name} needs no order right now, so a quantity must be given`);
        return { sku: row.sku, quantity, note: f.note };
      });
      const orders = await createDrafts(workspaceId, lines, "assistant");
      return {
        data: { drafts: orders.map((o) => ({ id: o.id, supplier: o.supplier, order_date: o.orderDate, lines: o.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity })) })), state: "waiting for human approval" },
        summary: `${plural(orders.length, "draft")} prepared, waiting for approval`, skus: lines.map((l) => l.sku), orders,
      };
    }
  }
}
