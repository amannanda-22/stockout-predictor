/** HTTP API. Every route is declared once, with its schemas; the OpenAPI file is built from the same declarations. */
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { approvalInput, ask, claudeEnabled, resume } from "./agent/graph.ts";
import { catalogue, type Catalogue } from "./lib/catalogue.ts";
import { HttpError } from "./lib/errors.ts";
import { missingFiles } from "./lib/files.ts";
import * as reports from "./lib/reports.ts";
import * as work from "./lib/workspace.ts";
import { workflow } from "./lib/workflow-store.ts";
import { renderDocs } from "./docs.ts";
import { toCsv } from "../shared/csv.ts";
import { filterProducts, sortProducts } from "../shared/products.ts";
import * as s from "../shared/schemas.ts";

interface Input<Q, B> {
  data: Catalogue;
  workspace: work.Workspace;
  /** The workspace id for routes that write. */
  id: string;
  params: Record<string, string>;
  query: Q;
  body: B;
  c: Context;
}
interface Definition<Q extends z.ZodType, B extends z.ZodType> {
  tag: string;
  summary: string;
  query?: Q;
  body?: B;
  response?: z.ZodType;
  /** Needs a workspace, because it saves something. */
  writes?: boolean;
  /** Never cached and never shared, e.g. CSV downloads of private drafts. */
  raw?: string;
  run: (input: Input<z.output<Q>, z.output<B>>) => unknown;
}

const app = new Hono().basePath("/api");
const paths: Record<string, Record<string, unknown>> = {};
const workspaceId = z.uuid();
const origins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);

app.use(secureHeaders());
app.use(cors({ origin: origins, allowHeaders: ["content-type", "x-workspace"], allowMethods: ["GET", "POST", "PUT", "OPTIONS"] }));

app.use(async (c, next) => {
  const started = performance.now();
  await next();
  console.log(JSON.stringify({ method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(performance.now() - started) }));
});

// Per instance, so it slows a single noisy client. Netlify's own limit (netlify/functions/api.ts) covers the whole site.
const windows = new Map<string, { count: number; until: number }>();
app.use(async (c, next) => {
  const assistant = c.req.path.startsWith("/api/assistant");
  const client = c.req.header("x-nf-client-connection-ip") ?? "local";
  const key = `${client}:${assistant}`;
  const limit = Number(process.env.RATE_LIMIT ?? (assistant ? 30 : 300));
  const now = Date.now();
  let window = windows.get(key);
  if (!window || window.until < now) {
    if (windows.size > 5000) windows.clear();
    windows.set(key, (window = { count: 0, until: now + 60_000 }));
  }
  if (++window.count > limit) {
    c.header("Retry-After", String(Math.ceil((window.until - now) / 1000)));
    throw new HttpError(429, "rate_limited", "Too many requests. Wait a minute and try again.");
  }
  await next();
});

app.onError((error, c) => {
  if (error instanceof HttpError) return c.json({ error: { code: error.code, message: error.message } }, error.status);
  if (error instanceof z.ZodError) return c.json({ error: invalid(error) }, 422);
  console.error(error);
  return c.json({ error: { code: "internal", message: "Something went wrong on the server. Try again in a moment." } }, 500);
});
app.notFound((c) => c.json({ error: { code: "not_found", message: `No endpoint at ${c.req.path}` } }, 404));

function invalid(error: z.ZodError) {
  const fields = Object.fromEntries(error.issues.map((i) => [i.path.join(".") || "body", i.message]));
  return { code: "invalid", message: Object.values(fields)[0] ?? "Invalid request", fields };
}

function route<Q extends z.ZodType = z.ZodUndefined, B extends z.ZodType = z.ZodUndefined>(
  method: "get" | "post" | "put", path: string, d: Definition<Q, B>,
) {
  const json = (schema: z.ZodType) => {
    const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    return { content: { "application/json": { schema: rest } } };
  };
  const query = d.query ? (z.toJSONSchema(d.query, { io: "input" }).properties as Record<string, object>) : {};
  const names = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
  const url = `/api${path.replace(/:(\w+)/g, "{$1}")}`;
  paths[url] = {
    ...paths[url],
    [method]: {
      tags: [d.tag],
      summary: d.summary,
      parameters: [
        ...names.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } })),
        ...Object.entries(query).map(([name, schema]) => ({ name, in: "query", required: false, schema })),
        { name: "x-workspace", in: "header", required: Boolean(d.writes), schema: { type: "string", format: "uuid" }, description: "Your private demo workspace" },
      ],
      ...(d.body ? { requestBody: { required: true, ...json(d.body) } } : {}),
      responses: {
        200: { description: "Success", ...(d.raw ? { content: { [d.raw]: { schema: { type: "string" } } } } : d.response ? json(d.response) : {}) },
        422: { description: "Invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      },
    },
  };

  app.on(method.toUpperCase(), path, async (c) => {
    const header = c.req.header("x-workspace");
    if (header && !workspaceId.safeParse(header).success) throw new HttpError(400, "invalid_workspace", "x-workspace must be a UUID");
    if (d.writes && !header) throw new HttpError(400, "workspace_required", "Send an x-workspace header with a UUID to save changes");
    const parsedQuery = d.query?.safeParse(c.req.query());
    if (parsedQuery && !parsedQuery.success) return c.json({ error: invalid(parsedQuery.error) }, 422);
    let body: unknown;
    if (d.body) {
      try {
        body = await c.req.json();
      } catch {
        throw new HttpError(400, "invalid_json", "The request body must be JSON");
      }
      const parsed = d.body.safeParse(body);
      if (!parsed.success) return c.json({ error: invalid(parsed.error) }, 422);
      body = parsed.data;
    }
    const data = await catalogue();
    const workspace = await work.loadWorkspace(header ?? null, data);
    const result = await d.run({ data, workspace, id: header ?? "", params: c.req.param() as Record<string, string>, query: parsedQuery?.data as z.output<Q>, body: body as z.output<B>, c });
    if (result instanceof Response) return result;
    // Visitors without a workspace all see the same data, so the CDN can answer for the function.
    if (method === "get" && !header) {
      c.header("Cache-Control", "public, max-age=0, must-revalidate");
      c.header("Netlify-CDN-Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
      c.header("Netlify-Vary", "query,header=x-workspace");
    } else c.header("Cache-Control", "private, no-store");
    return c.json(result as object);
  });
}

const csv = (c: Context, name: string, text: string) =>
  c.body(text, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" });

// ---- System -------------------------------------------------------------------------------------------------------
route("get", "/health", {
  tag: "System", summary: "Service state, data date and which stores and assistant are in use", response: s.healthSchema,
  run: ({ data }): s.Health => {
    const missing = missingFiles();
    if (missing.length) throw new Error(`Files missing from the deployment: ${missing.join(", ")}`);
    return {
      status: "ok", businessDate: data.businessDate, lastRun: data.generatedAt, model: data.modelVersion, dataOrigin: data.db.origin,
      workflowStore: process.env.NETLIFY_DB_URL ? "postgres" : "sqlite", assistant: claudeEnabled() ? "claude" : "rules",
    };
  },
});

// ---- Inventory ----------------------------------------------------------------------------------------------------
route("get", "/overview", {
  tag: "Inventory", summary: "Headline figures, demand trend and the most urgent products", response: s.overviewSchema,
  run: async ({ data, workspace }) => reports.overview(data, workspace, (await work.recommendations(data, workspace)).filter((r) => r.state === "pending").length),
});
route("get", "/products", {
  tag: "Inventory", summary: "Search, filter, sort and page through products", query: s.productQuery, response: s.productList,
  run: ({ data, workspace, query }) => {
    const rows = sortProducts(filterProducts(reports.rowsFor(data, workspace), query), query.sort, query.direction);
    const from = (query.page - 1) * query.pageSize;
    return { businessDate: data.businessDate, total: rows.length, items: rows.slice(from, from + query.pageSize) };
  },
});
route("get", "/products/:sku", {
  tag: "Inventory", summary: "One product: stock, forecast, history, supplier and the reasoning behind its status", response: s.productDetail,
  run: ({ data, workspace, params }) => reports.productDetail(data, workspace, params.sku!.toUpperCase()),
});
route("get", "/products/:sku/sales", {
  tag: "Inventory", summary: "Daily sales history", query: z.object({ days: z.coerce.number().int().min(1).max(730).default(180) }),
  run: ({ data, params, query }) => reports.salesHistory(data, params.sku!.toUpperCase(), query.days),
});
route("get", "/inventory", {
  tag: "Inventory", summary: "Stock on hand, on order and days of cover for every product",
  run: ({ data, workspace }) => ({
    businessDate: data.businessDate,
    items: reports.rowsFor(data, workspace).map(({ sku, name, onHand, incoming, incomingDate, daysOfCover, status, overstocked }) => ({ sku, name, onHand, incoming, incomingDate, daysOfCover, status, overstocked })),
  }),
});
route("get", "/risk", {
  tag: "Inventory", summary: "Stock-out dates and probabilities, highest risk first",
  run: ({ data, workspace }) => ({
    businessDate: data.businessDate,
    items: sortProducts(reports.rowsFor(data, workspace), "risk", "asc").map(({ sku, name, status, stockoutDate, stockoutProbability, exposure, orderBy }) => ({ sku, name, status, stockoutDate, stockoutProbability, exposure, orderBy })),
  }),
});
route("get", "/segments", {
  tag: "Inventory", summary: "ABC/XYZ matrix with your thresholds", response: s.segmentsSchema, run: ({ data, workspace }) => reports.segmentMatrix(data, workspace),
});

// ---- Forecasts ----------------------------------------------------------------------------------------------------
route("get", "/forecasts/:sku", {
  tag: "Forecasts", summary: "The forecast stored by the last pipeline run",
  run: ({ data, params }) => {
    const item = data.items.get(params.sku!.toUpperCase());
    if (!item) throw new HttpError(404, "not_found", `No product has the code ${params.sku}`);
    return { sku: item.sku, model: item.model, reason: item.reason, generatedAt: data.generatedAt, points: item.forecast };
  },
});
route("post", "/forecasts/:sku/run", {
  tag: "Forecasts", summary: "Run the LightGBM model now for one product", response: s.liveForecast,
  run: ({ data, params }) => reports.forecastNow(data, params.sku!.toUpperCase()),
});
route("get", "/models", { tag: "Forecasts", summary: "Walk-forward results, calibration, live accuracy and versions", response: s.modelReport, run: ({ data }) => reports.models(data) });

// ---- Replenishment ------------------------------------------------------------------------------------------------
route("get", "/recommendations", {
  tag: "Replenishment", summary: "Recommended orders with your decisions", response: s.recommendationList,
  run: async ({ data, workspace }) => ({ businessDate: data.businessDate, items: await work.recommendations(data, workspace) }),
});
route("post", "/recommendations/:sku/decision", {
  tag: "Replenishment", summary: "Approve, edit, reject or reopen a recommendation", body: s.decisionInput, response: s.recommendationRow, writes: true,
  run: ({ id, params, body }) => work.decideRecommendation(id, params.sku!, body),
});
route("get", "/recommendations.csv", {
  tag: "Replenishment", summary: "Recommendations as CSV", raw: "text/csv",
  run: async ({ data, workspace, c }) =>
    csv(c, `recommendations-${data.businessDate}.csv`, toCsv(
      ["Product ID", "Product", "Category", "Supplier", "Status", "Decision", "In stock", "On order", "Lead time (days)", "Reorder point", "Safety stock", "Recommended quantity", "Quantity", "Order date", "Stock-out date", "Stock-out risk", "Unit price (GBP)", "Reason", "Note"],
      (await work.recommendations(data, workspace)).map((r) => [
        r.sku, r.name, r.category, r.supplier, r.status, r.state.replace("_", " "), r.onHand, r.incoming, r.leadTimeDays, Math.round(r.reorderPoint), Math.round(r.safetyStock), r.orderQuantity,
        r.quantity, r.orderDate, r.stockoutDate, Number(r.stockoutProbability.toFixed(3)), r.unitPrice, r.rationale, r.note,
      ]))),
});
route("post", "/simulate", {
  tag: "Replenishment", summary: "Recalculate every order under a what-if scenario. Saves nothing.", body: s.scenarioSchema, response: s.simulationSchema,
  run: ({ data, workspace, body }) => reports.simulate(data, workspace, body),
});

// ---- Purchase orders ----------------------------------------------------------------------------------------------
const draftBody = z.object({ lines: z.array(z.object({ sku: z.string(), quantity: z.number().int().min(1).max(100_000), orderDate: s.isoDate.optional(), note: z.string().max(500).optional() })).min(1).max(140) });
route("get", "/purchase-orders", {
  tag: "Purchase orders", summary: "Your purchase-order drafts", response: s.draftOrderList, run: async ({ workspace }) => ({ items: await work.draftOrders(workspace.id) }),
});
route("post", "/purchase-orders", {
  tag: "Purchase orders", summary: "Create drafts, one per supplier. Nothing is sent to a supplier.", body: draftBody, response: s.draftOrderList, writes: true,
  run: async ({ id, body }) => ({ items: await work.createDrafts(id, body.lines, "recommendations") }),
});
route("post", "/purchase-orders/:id/decision", {
  tag: "Purchase orders", summary: "Approve (with optional edits) or reject a draft", body: s.orderDecisionInput, response: s.draftOrder, writes: true,
  run: ({ id, params, body }) => work.decideOrder(id, params.id!, body),
});
route("get", "/purchase-orders/:id/export", {
  tag: "Purchase orders", summary: "One draft as CSV", raw: "text/csv",
  run: async ({ workspace, params, c }) => {
    const order = (await work.draftOrders(workspace.id)).find((o) => o.id === params.id);
    if (!order) throw new HttpError(404, "not_found", `There is no draft called ${params.id}`);
    return csv(c, `${order.id}.csv`, toCsv(
      ["Order", "State", "Supplier", "Order date", "Expected", "Product ID", "Product", "Quantity", "Selling price (GBP)", "Reason"],
      order.items.map((i) => [order.id, order.status, order.supplier, order.orderDate, order.expectedDate, i.sku, i.name, i.quantity, i.unitPrice, i.rationale])));
  },
});
route("get", "/history", {
  tag: "Purchase orders", summary: "Every decision made in your workspace", response: s.historyList, run: async ({ workspace }) => ({ items: await work.history(workspace.id) }),
});

// ---- Assistant ----------------------------------------------------------------------------------------------------
function stream(events: AsyncGenerator<s.AssistantEvent>): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: s.AssistantEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        for await (const event of events) send(event);
      } catch (error) {
        if (!(error instanceof HttpError)) console.error(error);
        send({ type: "error", message: error instanceof HttpError ? error.message : "The assistant stopped unexpectedly. Ask again." });
        send({ type: "done" });
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "private, no-store", "X-Accel-Buffering": "no" } });
}
route("post", "/assistant", {
  tag: "Assistant", summary: "Ask a question. Streams one JSON event per line, including each tool call as it runs.", writes: true, raw: "application/x-ndjson",
  body: z.object({ question: z.string().trim().min(2, "Ask a question").max(600, "Keep questions under 600 characters"), threadId: z.uuid() }),
  run: ({ id, body }) => stream(ask(body.question, body.threadId, id)),
});
route("post", "/assistant/resume", {
  tag: "Assistant", summary: "Approve, edit or reject the drafts the assistant is waiting on", writes: true, raw: "application/x-ndjson",
  body: z.object({ threadId: z.uuid(), decisions: approvalInput }), run: ({ id, body }) => stream(resume(body.threadId, id, body.decisions)),
});

// ---- Data ---------------------------------------------------------------------------------------------------------
route("get", "/insights", {
  tag: "Data", summary: "Data quality, seasonality, decomposition, outliers and demand distribution", response: s.insightsSchema,
  run: ({ data }) => Object.fromEntries(["quality", "seasonality", "decomposition", "outliers", "distribution"].map((key) => [key, reports.insight(data, key)])),
});
route("get", "/reports", {
  tag: "Data", summary: "Available SQL reports", response: s.reportList,
  run: () => ({ reports: Object.entries(reports.REPORTS).map(([name, title]) => ({ name, title, sql: `/api/reports/${name}` })) }),
});
route("get", "/reports/:name", {
  tag: "Data", summary: "Run one SQL report. The response includes the query.", response: s.reportResult, run: ({ data, workspace, params }) => reports.runReport(data, workspace, params.name!),
});
route("get", "/pipeline", { tag: "Data", summary: "Recent pipeline runs with their steps and data checks", response: s.pipelineReport, run: ({ data }) => reports.pipeline(data) });
route("post", "/pipeline/run", {
  tag: "Data", summary: "Run the pipeline now. Only on a local installation; the live site is updated by GitHub Actions.", writes: true,
  run: async ({ data }) => {
    if (process.env.PIPELINE_CONTROL !== "local") throw new HttpError(501, "not_available", `Runs on the live site are started from GitHub Actions: ${reports.pipeline(data).workflowUrl}`);
    const { runPipeline } = await import("./lib/local-pipeline.ts");
    return runPipeline();
  },
});
route("get", "/settings", { tag: "Settings", summary: "Your planning settings", response: s.settingsSchema, run: ({ workspace }) => workspace.settings });
route("put", "/settings", {
  tag: "Settings", summary: "Change your planning settings", body: s.settingsSchema, response: s.settingsSchema, writes: true,
  run: async ({ id, body }) => {
    await work.saveSettings(id, body);
    return body;
  },
});

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Stock-out Predictor API", version: "1.0.0",
    description: "Demand forecasts, stock-out risk and reorder recommendations. Sales are real (Online Retail II, 2009 to 2011, CC BY 4.0). Stock, suppliers and purchase orders are simulated.",
  },
  servers: [{ url: "/" }],
  paths,
  components: { schemas: { Error: z.toJSONSchema(s.errorSchema) } },
};
app.get("/openapi.json", (c) => c.json(openapi));
app.get("/docs", (c) => c.html(renderDocs(openapi)));
app.get("/health/database", async (c) => {
  const db = await workflow();
  await db.query("SELECT 1 AS ok");
  return c.json({ status: "ok", store: db.kind });
});

export default app;
