/** Contracts shared by the API and the browser. Responses are parsed with these on arrival. */
import { z } from "zod";

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2011-10-14");
export const status = z.enum(["critical", "reorder", "watch", "healthy"]);
export const recommendationState = z.enum(["pending", "approved", "rejected", "draft_created"]);
export const orderStatus = z.enum(["draft", "approved", "rejected"]);

export const settingsSchema = z
  .object({
    serviceLevel: z.number().min(0.5, "At least 50%").max(0.995, "At most 99.5%"),
    coverDays: z.number().int().min(7, "At least 7 days").max(84, "At most 84 days"),
    abcFirst: z.number().min(0.3).max(0.9),
    abcSecond: z.number().min(0.5).max(0.99),
    xyzFirst: z.number().min(0.1).max(1),
    xyzSecond: z.number().min(0.3).max(3),
  })
  .refine((s) => s.abcFirst < s.abcSecond, { path: ["abcSecond"], message: "B must end above where A ends" })
  .refine((s) => s.xyzFirst < s.xyzSecond, { path: ["xyzSecond"], message: "Y must end above where X ends" });
export const DEFAULT_SETTINGS = {
  serviceLevel: 0.95, coverDays: 28, abcFirst: 0.8, abcSecond: 0.95, xyzFirst: 0.5, xyzSecond: 1,
} satisfies z.infer<typeof settingsSchema>;

export const scenarioSchema = z.object({
  demandFactor: z.number().min(0.2).max(3).default(1),
  leadTimeExtra: z.number().min(0).max(45).default(0),
  inboundDelay: z.number().int().min(0).max(45).default(0),
  serviceLevel: z.number().min(0.5).max(0.995).optional(),
  coverDays: z.number().int().min(7).max(84).optional(),
});

const nullable = <T extends z.ZodType>(type: T) => type.nullable();

export const productRow = z.object({
  sku: z.string(),
  name: z.string(),
  category: z.string(),
  supplierId: z.string(),
  supplier: z.string(),
  unitPrice: z.number(),
  packSize: z.number(),
  moq: z.number(),
  onHand: z.number(),
  incoming: z.number(),
  incomingDate: nullable(isoDate),
  stockValue: z.number(),
  dailyDemand: z.number(),
  forecast28: z.number(),
  model: z.string(),
  leadTimeDays: z.number(),
  leadTimeDemand: z.number(),
  safetyStock: z.number(),
  reorderPoint: z.number(),
  targetLevel: z.number(),
  orderQuantity: z.number(),
  daysOfCover: nullable(z.number()),
  stockoutDate: nullable(isoDate),
  stockoutProbability: z.number(),
  exposure: z.number(),
  orderBy: nullable(isoDate),
  status,
  overstocked: z.boolean(),
  abc: z.enum(["A", "B", "C"]),
  xyz: z.enum(["X", "Y", "Z"]),
  cv: nullable(z.number()),
  salesValue: z.number(),
  spark: z.array(z.number()),
});
export type ProductRow = z.infer<typeof productRow>;

export const productList = z.object({ businessDate: isoDate, total: z.number(), items: z.array(productRow) });

export const inventoryItem = z.object({
  onHand: z.number(), forecast: z.array(z.number()), sigmaDay: z.number(), gamma: z.number(), leadTimeMean: z.number(), leadTimeSd: z.number(),
  moq: z.number(), packSize: z.number(), inbound: z.array(z.object({ quantity: z.number(), daysUntil: z.number() })),
});

const dayValue = z.object({ date: isoDate, value: z.number() });
export const forecastPoint = z.object({ date: isoDate, horizon: z.number(), mean: z.number(), low: z.number(), high: z.number() });
export type ForecastPoint = z.infer<typeof forecastPoint>;

export const productDetail = z.object({
  businessDate: isoDate,
  product: productRow,
  rationale: z.string(),
  /** Exactly what shared/inventory.ts decides from, so the browser can re-run it for what-if questions. */
  inputs: inventoryItem,
  forecast: z.array(forecastPoint),
  history: z.array(dayValue),
  stock: z.array(z.object({ date: isoDate, onHand: z.number(), received: z.number(), unmet: z.number() })),
  inbound: z.array(z.object({ id: z.string(), quantity: z.number(), expected: isoDate, source: z.enum(["supplier", "workspace"]) })),
  supplier: z.object({ name: z.string(), leadTimeMean: z.number(), leadTimeSd: z.number(), ordersReceived: z.number() }),
  profile: z.object({
    model: z.string(), reason: z.string(), historyDays: z.number(), sigmaDay: z.number(), gamma: z.number(),
    leadTimeSigma: z.number(), backtestWape: nullable(z.number()), generatedAt: z.string(),
  }),
  backtest: z.array(z.object({
    date: isoDate, actual: z.number(), lightgbm: z.number(), prophet: z.number(), weekdayAverage: z.number(), seasonalNaive: z.number(),
  })),
});
export type ProductDetail = z.infer<typeof productDetail>;

export const overviewSchema = z.object({
  businessDate: isoDate,
  products: z.number(), units: z.number(), stockValue: z.number(),
  atRisk: z.number(), toReorder: z.number(), exposure: z.number(), overstocked: z.number(), pending: z.number(),
  accuracy: z.object({ backtest: z.number(), live: nullable(z.number()), liveDays: z.number() }),
  health: z.record(status, z.number()),
  trend: z.array(z.object({ date: isoDate, actual: nullable(z.number()), forecast: nullable(z.number()) })),
  valueByCategory: z.array(z.object({ category: z.string(), value: z.number(), units: z.number() })),
  urgent: z.array(productRow),
  upcoming: z.array(productRow),
});
export type Overview = z.infer<typeof overviewSchema>;

export const recommendationRow = productRow.extend({
  state: recommendationState,
  quantity: z.number(),
  orderDate: isoDate,
  note: z.string(),
  draftOrderId: nullable(z.string()),
  rationale: z.string(),
});
export type RecommendationRow = z.infer<typeof recommendationRow>;
export const recommendationList = z.object({ businessDate: isoDate, items: z.array(recommendationRow) });

export const decisionInput = z.object({
  action: z.enum(["approve", "reject", "reset"]),
  quantity: z.number().int("Whole units only").min(1, "Order at least one unit").max(100_000).optional(),
  orderDate: isoDate.optional(),
  note: z.string().max(500, "Keep notes under 500 characters").optional(),
});

export const draftItem = z.object({
  sku: z.string(), name: z.string(), quantity: z.number(), recommendedQuantity: z.number(), unitPrice: z.number(), rationale: z.string(),
});
export const draftOrder = z.object({
  id: z.string(), supplierId: z.string(), supplier: z.string(), status: orderStatus, source: z.enum(["recommendations", "assistant"]),
  orderDate: isoDate, expectedDate: isoDate, note: z.string(), createdAt: z.string(), decidedAt: nullable(z.string()), items: z.array(draftItem),
});
export type DraftOrder = z.infer<typeof draftOrder>;
export const draftOrderList = z.object({ items: z.array(draftOrder) });

export const orderDecisionInput = z.object({
  action: z.enum(["approve", "reject"]),
  items: z.array(z.object({ sku: z.string(), quantity: z.number().int().min(0).max(100_000) })).optional(),
  orderDate: isoDate.optional(),
  note: z.string().max(500).optional(),
});

export const historyList = z.object({
  items: z.array(z.object({
    id: z.string(), subjectType: z.string(), subjectId: z.string(), action: z.string(), detail: z.string(), actor: z.string(), createdAt: z.string(),
  })),
});

export const segmentsSchema = z.object({
  businessDate: isoDate,
  thresholds: z.object({ abcFirst: z.number(), abcSecond: z.number(), xyzFirst: z.number(), xyzSecond: z.number() }),
  cells: z.array(z.object({
    abc: z.enum(["A", "B", "C"]), xyz: z.enum(["X", "Y", "Z"]), products: z.number(), salesValue: z.number(), salesShare: z.number(),
    stockValue: z.number(), averageCv: nullable(z.number()), toReorder: z.number(),
  })),
});
export type Segments = z.infer<typeof segmentsSchema>;

const outcome = z.object({
  status, orderQuantity: z.number(), reorderPoint: z.number(), safetyStock: z.number(), stockoutProbability: z.number(), stockoutDate: nullable(isoDate),
});
const totals = z.object({ toReorder: z.number(), critical: z.number(), units: z.number(), safetyStock: z.number() });
export const simulationSchema = z.object({
  baseline: totals,
  scenario: totals,
  items: z.array(z.object({ sku: z.string(), name: z.string(), supplier: z.string(), before: outcome, after: outcome })),
});
export type Simulation = z.infer<typeof simulationSchema>;

export const liveForecast = z.object({
  sku: z.string(), modelVersion: z.string(), trainedThrough: isoDate, trees: z.number(), milliseconds: z.number(),
  points: z.array(forecastPoint), total: z.number(),
});

export const assistantEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), threadId: z.string(), mode: z.enum(["claude", "rules"]), notice: z.string().nullable() }),
  z.object({ type: z.literal("tool_start"), id: z.string(), name: z.string(), input: z.unknown() }),
  z.object({ type: z.literal("tool_end"), id: z.string(), name: z.string(), ok: z.boolean(), milliseconds: z.number(), summary: z.string() }),
  z.object({ type: z.literal("answer"), text: z.string(), skus: z.array(z.string()), mode: z.enum(["claude", "rules"]) }),
  z.object({ type: z.literal("approval"), order: draftOrder }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({ type: z.literal("done") }),
]);
export type AssistantEvent = z.infer<typeof assistantEvent>;
export type Settings = z.infer<typeof settingsSchema>;
export type Scenario = z.infer<typeof scenarioSchema>;
export type Status = z.infer<typeof status>;

export const productQuery = z.object({
  search: z.string().max(80).optional(),
  category: z.string().max(60).optional(),
  supplier: z.string().max(60).optional(),
  status: z.union([status, z.enum(["at_risk", "overstocked"])]).optional(),
  stock: z.enum(["out", "low", "in"]).optional(),
  segment: z.string().regex(/^[ABC]?[XYZ]?$/).optional(),
  sort: z.enum(["risk", "name", "category", "onHand", "dailyDemand", "daysOfCover", "stockoutDate", "reorderPoint", "safetyStock", "orderQuantity", "stockValue", "salesValue"]).default("risk"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});
export type ProductQuery = z.infer<typeof productQuery>;

const score = z.object({ mae: z.number(), rmse: z.number(), wape: z.number(), smape: z.number(), bias: z.number(), n: z.number() });
const gap = z.object({ gap: z.number(), low: z.number(), high: z.number() });
export const MODEL_NAMES = ["LightGBM", "Prophet", "Weekday average", "Seasonal naive"] as const;
export const modelReport = z.object({
  current: z.object({ id: z.string(), algorithm: z.string(), trainedThrough: isoDate, trainingRows: z.number(), createdAt: z.string() }),
  versions: z.array(z.object({ id: z.string(), trainedThrough: isoDate, trainingRows: z.number(), createdAt: z.string() })),
  live: z.object({ wape: nullable(z.number()), days: z.number(), since: nullable(isoDate), biasPercent: nullable(z.number()) }),
  mix: z.array(z.object({ model: z.string(), reason: z.string(), products: z.number() })),
  metrics: z.object({
    folds: z.number(), horizon: z.number(), products: z.number(), first_origin: isoDate, last_origin: isoDate, prophet_fallbacks: z.number(),
    models: z.record(z.string(), z.object({
      daily: score, totals: z.record(z.string(), score), folds: z.array(score.extend({ origin: isoDate, daily_wape: z.number() })),
    })),
    by_category: z.array(z.object({ category: z.string(), products: z.number() }).catchall(z.number())),
    comparison: z.record(z.string(), gap),
    interval: z.object({ target: z.number(), raw: z.number(), calibrated: z.number(), by_fold: z.array(z.number()), mean_width: z.number(), factor: z.number() }),
    service: z.array(z.object({ family: z.string(), target: z.number(), days: z.number(), achieved: z.number(), n: z.number() })),
    residuals: z.object({ bins: z.array(z.object({ from: z.number(), to: z.number(), share: z.number() })), mean: z.number(), skew: z.number(), lag1_correlation: z.number() }),
    /** Null on days the shop was closed in every fold. */
    wape_by_horizon: z.array(nullable(z.number())),
    importance: z.array(z.object({ feature: z.string(), share: z.number() })),
    ablation: z.object({ origins: z.array(isoDate), rejected: z.array(z.string()), results: z.record(z.string(), z.record(z.string(), z.number())) }).optional(),
  }),
});
export type ModelReport = z.infer<typeof modelReport>;

const step = z.object({ name: z.string(), status: z.string(), seconds: z.number(), detail: z.string() });
export const pipelineReport = z.object({
  control: z.enum(["local", "github"]),
  workflowUrl: z.string(),
  lastScheduled: nullable(z.string()),
  dataOrigin: z.string(),
  runs: z.array(z.object({
    id: z.number(), startedAt: z.string(), finishedAt: nullable(z.string()), businessDate: isoDate, trigger: z.string(), status: z.string(),
    model: nullable(z.string()), message: nullable(z.string()), steps: z.array(step),
    checks: z.array(z.object({ name: z.string(), passed: z.boolean(), severity: z.string(), detail: z.string() })), rowsChecked: z.number(),
  })),
});
export type PipelineReport = z.infer<typeof pipelineReport>;

export const insightsSchema = z.object({
  quality: z.object({
    source: z.string(), license: z.string(), raw_rows: z.number(), clean_rows: z.number(), first_day: isoDate, last_day: isoDate,
    missing_values: z.record(z.string(), z.number()), steps: z.array(z.object({ step: z.string(), rows_removed: z.number(), reason: z.string() })),
    trading_days: z.number(), selected_products: z.number(), selected_daily_rows: z.number(),
  }),
  seasonality: z.object({
    weekday: z.array(z.object({ day: z.number(), index: z.number() })),
    month: z.array(z.object({ year: z.number(), month: z.number(), units_per_open_day: z.number() })),
    category_weekly: z.record(z.string(), z.array(z.object({ week: isoDate, units: z.number() }))),
  }),
  decomposition: z.object({
    scale: z.string(), trend_strength: z.number(), seasonal_strength: z.number(),
    points: z.array(z.object({ date: isoDate, observed: z.number(), trend: z.number(), seasonal: z.number(), residual: z.number() })),
  }),
  outliers: z.object({
    tested_days: z.number(), found: z.number(),
    largest: z.array(z.object({ sku: z.string(), name: z.string(), date: isoDate, units: z.number(), typical: z.number(), score: z.number() })),
  }),
  distribution: z.object({
    bins: z.array(z.object({ label: z.string(), share: z.number() })), zero_share: z.number(), median_dispersion: z.number(), product_days: z.number(),
  }),
});
export type Insights = z.infer<typeof insightsSchema>;

export const reportList = z.object({ reports: z.array(z.object({ name: z.string(), title: z.string(), sql: z.string() })) });
export const reportResult = z.object({
  name: z.string(), title: z.string(), sql: z.string(), columns: z.array(z.string()), rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  milliseconds: z.number(),
});
export type ReportResult = z.infer<typeof reportResult>;

export const healthSchema = z.object({
  status: z.literal("ok"), businessDate: isoDate, lastRun: z.string(), model: z.string(), dataOrigin: z.string(),
  workflowStore: z.enum(["postgres", "sqlite"]), assistant: z.enum(["claude", "rules"]),
});
export type Health = z.infer<typeof healthSchema>;
export const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string(), fields: z.record(z.string(), z.string()).optional() }) });
