import type { Config } from "@netlify/functions";
import app from "../../server/app.ts";

export default (request: Request) => app.fetch(request);

export const config: Config = {
  path: "/api/*",
  rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
