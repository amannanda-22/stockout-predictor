/**
 * The assistant without a language model. It recognises common questions with
 * plain patterns, calls the same tools as the model would, and words the answer
 * from what those tools returned. The interface labels these answers "rule-based".
 */
import type { Catalogue } from "../lib/catalogue.ts";
import { longDay } from "../../shared/dates.ts";
import type { ToolName } from "./tools.ts";

export interface Call {
  id: string;
  name: ToolName;
  input: Record<string, unknown>;
}
export interface Finished extends Call {
  ok: boolean;
  data: unknown;
}

interface Product {
  sku: string; name: string; supplier: string; status: string; abc: string; xyz: string; in_stock?: number; on_order?: number; days_of_cover?: number | null;
  recommended_quantity?: number; recommended_today?: number; expected_stockout?: string | null; why?: string; next_28_days?: number; sold_last_28_days?: number;
  variability_cv?: number | null; chance_of_running_out_before_new_order?: number; reorder_point?: number;
}
interface Found {
  matching: number;
  products: Product[];
  total_units?: number;
  today?: { products_to_order: number; units: number };
  scenario?: { products_to_order: number; units: number };
}

type Intent = "draft" | "scenario" | "stockout" | "overstock" | "unstable" | "class" | "forecast" | "supplier" | "why" | "reorder" | "status" | "help";

interface Reading {
  intent: Intent;
  filter: { skus?: string[]; supplier?: string; category?: string; abc?: string };
  days?: number;
  change: Record<string, number>;
}

const number = (value: number) => Math.round(value).toLocaleString("en-GB");
const stop = new Set(["bag", "set", "box", "red", "the", "and", "for", "of", "with", "pack", "small", "large", "white", "black", "blue", "pink", "design", "holder", "sign"]);

function mentioned(text: string, data: Catalogue): string[] {
  const codes = (text.toUpperCase().match(/\b\d{5}[A-Z]{0,2}\b/g) ?? []).filter((c) => data.items.has(c));
  if (codes.length) return codes;
  const words = new Set(text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/));
  let best: { sku: string; score: number } | undefined;
  for (const item of data.items.values()) {
    const name = item.name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
    const matched = name.filter((w) => words.has(w));
    const distinctive = matched.filter((w) => w.length > 2 && !stop.has(w)).length;
    const score = matched.length / name.length + distinctive;
    if ((distinctive >= 2 || (distinctive === 1 && matched.length / name.length >= 0.6)) && score > (best?.score ?? 0)) best = { sku: item.sku, score };
  }
  return best ? [best.sku] : [];
}

export function read(question: string, data: Catalogue): Reading {
  const text = question.toLowerCase();
  const filter: Reading["filter"] = {};
  const skus = mentioned(question, data);
  if (skus.length) filter.skus = skus;
  const supplier = data.suppliers.find((s) => s.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 4).slice(0, 2).some((w) => text.includes(w)));
  if (supplier && !skus.length) filter.supplier = supplier.name;
  const category = [...new Set([...data.items.values()].map((i) => i.category))].find((c) => text.includes(c.toLowerCase()));
  if (category && !skus.length) filter.category = category;
  const abc = text.match(/\b([abc])[- ]?(?:class|items|products|rated)\b|\bclass ([abc])\b/);
  if (abc) filter.abc = (abc[1] ?? abc[2])!.toUpperCase();

  const change: Record<string, number> = {};
  const percent = text.match(/(\d{1,3})\s*(?:%|percent)/);
  const amount = percent ? Number(percent[1]) / 100 : 0.25;
  if (/service level/.test(text) && percent) change.service_level = Math.min(Math.max(amount, 0.5), 0.995);
  else if (/demand|sales/.test(text) && /\b(increas|ris|jump|grow|doubl|higher|spik|surg)/.test(text)) change.demand_factor = /doubl/.test(text) ? 2 : Math.min(1 + amount, 3);
  else if (/demand|sales/.test(text) && /\b(drop|fall|decreas|lower|slow|halv)/.test(text)) change.demand_factor = /halv/.test(text) ? 0.5 : Math.max(1 - amount, 0.2);
  if (/lead[- ]?time|supplier|deliver|shipping/.test(text) && /\b(increas|longer|late|delay|slip|extra|slower)/.test(text)) {
    const extra = text.match(/(\d{1,2})\s*(day|week)/);
    change.lead_time_extra_days = extra ? Math.min(Number(extra[1]) * (extra[2] === "week" ? 7 : 1), 45) : 7;
  }

  const span = text.match(/(?:next|within|in)\s+(?:the\s+)?(?:next\s+)?(\d{1,2}|seven|ten|fourteen|two|three|four)?\s*(day|week|month)/);
  const words: Record<string, number> = { seven: 7, ten: 10, fourteen: 14, two: 2, three: 3, four: 4 };
  const size = span ? (span[1] ? (words[span[1]] ?? Number(span[1])) : 1) * (span[2] === "week" ? 7 : span[2] === "month" ? 30 : 1) : undefined;
  const days = size ? Math.min(Math.max(size, 1), 60) : undefined;

  const intent: Intent =
    /\b(draft|purchase order|raise (an )?order|create (an |a )?(po|order)|prepare (an |a )?(po|order))\b/.test(text) ? "draft"
    : Object.keys(change).length ? "scenario"
    : /overstock|too much|excess|slow[- ]moving|surplus/.test(text) ? "overstock"
    : /\bwhy\b|explain|reason/.test(text) ? "why"
    : /stock[- ]?out|run(ning)? out|out of stock|at risk|high risk/.test(text) ? "stockout"
    : /unstable|volatil|variab|erratic|unpredictable/.test(text) ? "unstable"
    : /reorder|re-order|order|buy|replenish|restock/.test(text) ? "reorder"
    : /forecast|demand|sell|trend/.test(text) ? "forecast"
    : filter.abc || /\babc\b|\bxyz\b|segment|classif/.test(text) ? "class"
    : /supplier|lead[- ]?time|vendor/.test(text) ? "supplier"
    : skus.length || filter.category || filter.supplier || /status|stock|inventory|attention/.test(text) ? "status"
    : "help";
  return { intent, filter, days, change };
}

/** The next tool calls, given what has already come back. An empty list means it is time to answer. */
export function plan(question: string, data: Catalogue, finished: Finished[]): Omit<Call, "id">[] {
  const { intent, filter, days, change } = read(question, data);
  if (!finished.length) {
    switch (intent) {
      case "draft": return [{ name: "calculate_reorder_quantity", input: { ...filter, limit: filter.skus || filter.supplier ? 20 : 5 } }];
      case "scenario": return [{ name: "calculate_reorder_quantity", input: { ...filter, ...change, limit: 8 } }];
      case "stockout": return [{ name: "get_stockout_risk", input: { ...filter, ...(filter.skus ? {} : { within_days: days ?? 14 }), limit: 10 } }];
      case "overstock": return [{ name: "get_inventory_status", input: { ...filter, overstocked: true, limit: 10 } }];
      case "unstable": return [{ name: "get_abc_xyz_classification", input: { ...filter, xyz: "Z", limit: 10 } }];
      case "class": return [{ name: "get_abc_xyz_classification", input: { ...filter, limit: 40 } }, { name: "calculate_reorder_quantity", input: { ...filter, limit: 10 } }];
      case "forecast": return [{ name: "get_demand_forecast", input: { ...filter, limit: 8 } }];
      case "supplier": return [{ name: "get_supplier_lead_time", input: filter.supplier ? { supplier: filter.supplier } : {} }];
      case "why": return filter.skus
          ? [{ name: "get_stockout_risk", input: filter }, { name: "get_demand_forecast", input: filter }, { name: "get_abc_xyz_classification", input: filter }]
          : [{ name: "get_stockout_risk", input: { ...filter, limit: 3 } }];
      case "reorder": return [{ name: "calculate_reorder_quantity", input: { ...filter, limit: 12 } }];
      case "status": return [{ name: "get_inventory_status", input: { ...filter, limit: 10 } }];
      case "help": return [];
    }
  }
  const last = finished.at(-1)!;
  if (intent === "draft" && last.name === "calculate_reorder_quantity" && last.ok) {
    const lines = (last.data as Found).products.filter((p) => (p.recommended_quantity ?? 0) > 0).map((p) => ({ sku: p.sku }));
    if (lines.length) return [{ name: "generate_purchase_order_draft", input: { lines } }];
  }
  return [];
}

const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

export function compose(question: string, data: Catalogue, finished: Finished[]): string {
  const { intent, filter, days, change } = read(question, data);
  const failed = finished.find((f) => !f.ok);
  if (failed) return String((failed.data as { error: string }).error);
  const found = (name: ToolName) => finished.find((f) => f.name === name)?.data as Found | undefined;
  const scope = filter.supplier ? ` from ${filter.supplier}` : filter.category ? ` in ${filter.category}` : filter.abc ? ` in class ${filter.abc}` : "";

  switch (intent) {
    case "reorder": {
      const r = found("calculate_reorder_quantity")!;
      const due = r.products.filter((p) => p.recommended_quantity! > 0);
      if (!due.length) return filter.skus ? r.products[0]!.why! : `Nothing${scope} needs an order today.`;
      return `${r.matching} product${r.matching === 1 ? "" : "s"}${scope} should be ordered now, ${number(r.total_units!)} units in all. Most urgent first:\n\n${list(due.slice(0, 8).map((p) => `**${p.name}**: order ${number(p.recommended_quantity!)}. ${number(p.in_stock!)} in stock against a reorder point of ${number(p.reorder_point!)}.`))}\n\nAsk me to draft the purchase order and I will prepare it for your approval.`;
    }
    case "draft": {
      if (!found("generate_purchase_order_draft")) return `Nothing${scope} needs an order today, so there is nothing to draft.`;
      return "The draft is ready. Nothing is final until you approve it.";
    }
    case "stockout": {
      const r = found("get_stockout_risk")!;
      if (filter.skus) return r.products.map((p) => `**${p.name}**: ${p.why}`).join("\n\n");
      if (!r.matching) return `No product${scope} is expected to run out in the next ${days ?? 14} days.`;
      return `${r.matching} product${r.matching === 1 ? " is" : "s are"}${scope} expected to run out in the next ${days ?? 14} days if demand follows the forecast:\n\n${list(r.products.map((p) => `**${p.name}**: ${p.in_stock ? `around ${longDay(p.expected_stockout!)}, ${number(p.in_stock)} in stock` : "out of stock now"}, ${p.on_order ? `${number(p.on_order)} on order` : "nothing on order"}.`))}`;
    }
    case "overstock": {
      const r = found("get_inventory_status")!;
      if (!r.matching) return `No product${scope} holds more than 90 days of demand.`;
      return `${r.matching} product${r.matching === 1 ? " holds" : "s hold"} more than 90 days of forecast demand${scope}:\n\n${list(r.products.map((p) => `**${p.name}**: ${number(p.in_stock!)} units, about ${number(p.days_of_cover!)} days.`))}`;
    }
    case "unstable": {
      const r = found("get_abc_xyz_classification")!;
      return `${r.matching} product${r.matching === 1 ? "" : "s"}${scope} fall in class Z, where weekly demand varies by more than its own average. The least stable:\n\n${list(r.products.slice(0, 8).map((p) => `**${p.name}**: variation ${p.variability_cv}, value class ${p.abc}.`))}\n\nTheir forecasts are less certain, so they carry more safety stock.`;
    }
    case "class": {
      const all = found("get_abc_xyz_classification")!;
      const r = found("calculate_reorder_quantity")!;
      const due = r.products.filter((p) => p.recommended_quantity! > 0);
      return `${all.matching} products${scope}. ${due.length ? `${r.matching} need attention now:\n\n${list(due.map((p) => `**${p.name}** (${p.abc}${p.xyz}): order ${number(p.recommended_quantity!)}.`))}` : "None of them need an order today."}`;
    }
    case "forecast": {
      const r = found("get_demand_forecast")!;
      return `Forecast demand for the next 28 days${scope}:\n\n${list(r.products.map((p) => `**${p.name}**: ${number(p.next_28_days!)} units, against ${number(p.sold_last_28_days!)} sold in the last 28 days.`))}`;
    }
    case "supplier": {
      const { suppliers } = finished[0]!.data as { suppliers: { name: string; average_days: number; spread_days: number; p90_days: number; on_time_percent: number }[] };
      return `Measured from received orders (the supplier data is simulated):\n\n${list(suppliers.map((s) => `**${s.name}**: ${s.average_days} days on average, give or take ${s.spread_days}. 9 in 10 orders arrive within ${s.p90_days} days.`))}`;
    }
    case "why": {
      const risk = found("get_stockout_risk")!;
      if (!filter.skus) return `The products with the highest risk right now:\n\n${risk.products.map((p) => `**${p.name}** (${p.sku}): ${p.why}`).join("\n\n")}\n\nName a product to see its forecast and class as well.`;
      const p = risk.products[0]!;
      const f = found("get_demand_forecast")!.products[0]!;
      const c = found("get_abc_xyz_classification")!.products[0]!;
      return `**${p.name}** is marked ${p.status}. ${p.why}\n\nDemand for the next 28 days is forecast at ${number(f.next_28_days!)} units, against ${number(f.sold_last_28_days!)} sold in the last 28. It is a class ${c.abc}${c.xyz} product: ${c.xyz === "X" ? "steady" : c.xyz === "Y" ? "moderately variable" : "highly variable"} weekly demand.`;
    }
    case "scenario": {
      const r = found("calculate_reorder_quantity")!;
      const parts = [
        change.demand_factor && `demand ${change.demand_factor > 1 ? "rises" : "falls"} by ${Math.round(Math.abs(change.demand_factor - 1) * 100)}%`,
        change.lead_time_extra_days && `lead times grow by ${change.lead_time_extra_days} days`,
        change.service_level && `the service level is ${change.service_level * 100}%`,
      ].filter(Boolean);
      const changed = r.products.filter((p) => p.recommended_quantity !== p.recommended_today).slice(0, 6);
      return `If ${parts.join(" and ")}, ${r.scenario!.products_to_order} products${scope} would need an order now instead of ${r.today!.products_to_order}, and the total goes from ${number(r.today!.units)} to ${number(r.scenario!.units)} units.${changed.length ? `\n\n${list(changed.map((p) => `**${p.name}**: ${number(p.recommended_today!)} becomes ${number(p.recommended_quantity!)}.`))}` : ""}`;
    }
    case "status": {
      const r = found("get_inventory_status")!;
      if (!r.matching) return `I found no products${scope}.`;
      return filter.skus ? r.products.map((p) => `**${p.name}** is marked ${p.status}. ${p.why}`).join("\n\n")
        : `${r.matching} products${scope}. The ones to look at first:\n\n${list(r.products.slice(0, 6).map((p) => `**${p.name}**: ${p.status}, ${number(p.in_stock!)} in stock.`))}`;
    }
    case "help":
      return `I can answer questions about this inventory, for example:\n\n${list(["What should I reorder this week?", "Which products may stock out in the next seven days?", "What happens if supplier lead times increase by 5 days?", "Which products are overstocked?", "Draft a purchase order for Aldermoor Textiles"])}`;
  }
}
