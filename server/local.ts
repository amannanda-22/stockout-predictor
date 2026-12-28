/** Local server: the API, plus the built site when dist/ exists. Listens on this computer only. */
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import { Hono } from "hono";

process.env.PIPELINE_CONTROL ??= "local";
const { default: api } = await import("./app.ts");

const app = new Hono();
app.route("/", api);
if (existsSync("dist/index.html")) {
  app.use("*", serveStatic({ root: "dist" }));
  app.get("*", serveStatic({ path: "dist/index.html" }));
}
const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => console.log(`Stock-out Predictor is running at http://localhost:${port}`));
