import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

/** The database the pipeline publishes: picked up without a deploy, and never required for the site to answer. */
let server: Server;
let published = false;
let requests = 0;
const file = readFileSync("data/snapshot/stockout.db.gz");

beforeAll(async () => {
  server = createServer((request, response) => {
    requests += 1;
    if (!published) response.writeHead(404).end();
    else if (request.headers["if-none-match"] === '"v1"') response.writeHead(304).end();
    else response.writeHead(200, { etag: '"v1"' }).end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("DATA_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}/stockout.db.gz`);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.resetModules();
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.close();
});

test("data files are found when the function runs from another folder", async () => {
  const cwd = vi.spyOn(process, "cwd").mockReturnValue("/somewhere/else");
  vi.resetModules();
  const { missingFiles } = await import("../../server/lib/files.ts");
  const { namedSql } = await import("../../server/lib/analytics-store.ts");
  expect(missingFiles()).toEqual([]);
  expect(namedSql("xyz_segmentation")).toContain("SELECT");
  cwd.mockRestore();
});

test("falls back to the snapshot, then switches to the published data and keeps it through an outage", async () => {
  const { analytics } = await import("../../server/lib/analytics-store.ts");
  const start = Date.now();
  const now = vi.spyOn(Date, "now");
  const at = async (seconds: number) => {
    now.mockReturnValue(start + seconds * 1000);
    return { origin: (await analytics()).origin, requests };
  };
  expect(await at(0)).toEqual({ origin: "bundled snapshot", requests: 1 });
  published = true;
  expect(await at(30)).toEqual({ origin: "bundled snapshot", requests: 1 });
  expect(await at(61)).toEqual({ origin: "published", requests: 2 });
  expect(await at(300)).toEqual({ origin: "published", requests: 2 });
  expect(await at(700)).toEqual({ origin: "published", requests: 3 });
  published = false;
  expect(await at(1400)).toEqual({ origin: "published", requests: 4 });
  expect((await analytics()).one<{ n: number }>("SELECT COUNT(*) AS n FROM products")?.n).toBe(140);
});
