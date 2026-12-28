/**
 * Read-only access to the SQLite database the daily pipeline publishes.
 *
 * Locally that is data/stockout.db. On Netlify the function downloads the copy
 * on the repository's `data` branch and re-checks it every few minutes, so a
 * pipeline run reaches the site without a new deploy. If the download fails,
 * the snapshot bundled with the function is used and /api/health says so.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { projectFile } from "./files.ts";

const RECHECK_MS = 10 * 60_000;
const RETRY_MS = 60_000;
const LOCAL = projectFile("data", "stockout.db");
const SNAPSHOT = projectFile("data", "snapshot", "stockout.db.gz");
const SQL_DIRECTORY = projectFile("sql");

export interface AnalyticsDatabase {
  version: string;
  origin: "published" | "bundled snapshot" | "local file";
  all<T>(sql: string, parameters?: Record<string, SQLInputValue>): T[];
  one<T>(sql: string, parameters?: Record<string, SQLInputValue>): T | undefined;
  named<T>(query: string, parameters?: Record<string, SQLInputValue>): T[];
}

let current: AnalyticsDatabase | undefined;
let checkedAt = 0;
let failed = false;
let etag = "";
let pending: Promise<AnalyticsDatabase> | undefined;

function open(path: string, version: string, origin: AnalyticsDatabase["origin"]): AnalyticsDatabase {
  const database = new DatabaseSync(path, { readOnly: true });
  const all = <T>(sql: string, parameters: Record<string, SQLInputValue> = {}) =>
    database.prepare(sql).all(parameters).map((row) => ({ ...row })) as T[];
  return {
    version,
    origin,
    all,
    one: <T>(sql: string, parameters?: Record<string, SQLInputValue>) => all<T>(sql, parameters)[0],
    named: (query, parameters) => all(namedSql(query), parameters),
  };
}

function unpack(compressed: Uint8Array, version: string, origin: AnalyticsDatabase["origin"]): AnalyticsDatabase {
  // Looked up indirectly: the bundler follows a plain tmpdir() call and packs that whole folder into the function.
  const directory = [Reflect.apply(tmpdir, undefined, []), "stockout-predictor"].join(sep);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${version.replace(/[^a-z0-9]/gi, "").slice(0, 40) || "db"}-${process.pid}.db`);
  if (!existsSync(path)) writeFileSync(path, gunzipSync(compressed));
  return open(path, version, origin);
}

export function namedSql(query: string): string {
  if (!/^[a-z_]+$/.test(query)) throw new Error("Unknown query");
  return readFileSync(join(SQL_DIRECTORY, `${query}.sql`), "utf8");
}

async function refresh(): Promise<AnalyticsDatabase> {
  const url = process.env.DATA_URL;
  if (!url) {
    if (existsSync(LOCAL)) {
      const version = String(statSync(LOCAL).mtimeMs);
      return current?.version === version ? current : open(LOCAL, version, "local file");
    }
    return current ?? unpack(readFileSync(SNAPSHOT), "snapshot", "bundled snapshot");
  }
  failed = false;
  try {
    const response = await fetch(url, { headers: etag ? { "If-None-Match": etag } : {}, signal: AbortSignal.timeout(8000) });
    if (response.status === 304 && current) return current;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tag = response.headers.get("etag") ?? String(Date.now());
    const loaded = unpack(new Uint8Array(await response.arrayBuffer()), tag, "published");
    etag = tag;
    return loaded;
  } catch (error) {
    failed = true;
    console.error("Could not refresh the published database:", error);
    return current ?? unpack(readFileSync(SNAPSHOT), "snapshot", "bundled snapshot");
  }
}

export async function analytics(): Promise<AnalyticsDatabase> {
  const maxAge = process.env.DATA_URL ? (failed ? RETRY_MS : RECHECK_MS) : 2000;
  if (current && Date.now() - checkedAt < maxAge) return current;
  pending ??= refresh().finally(() => {
    pending = undefined;
    checkedAt = Date.now();
  });
  current = await pending;
  return current;
}
