/**
 * Read-write store for human decisions: Netlify Database (Postgres) in
 * production, a SQLite file locally. Queries use ? placeholders and stick to
 * SQL both understand.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { HttpError } from "./errors.ts";
import { projectFile } from "./files.ts";

export type Value = string | number | null;

export interface WorkflowDatabase {
  kind: "postgres" | "sqlite";
  query<T = Record<string, unknown>>(sql: string, parameters?: Value[]): Promise<T[]>;
}

let instance: Promise<WorkflowDatabase> | undefined;

async function postgres(): Promise<WorkflowDatabase> {
  const { getDatabase } = await import("@netlify/database");
  const database = getDatabase();
  return {
    kind: "postgres",
    async query<T>(sql: string, parameters: Value[] = []) {
      let index = 0;
      const text = sql.replace(/\?/g, () => `$${++index}`);
      return (await database.sql.unsafe(text, parameters, { rowMode: "object" })) as T[];
    },
  };
}

export function openSqlite(path: string): WorkflowDatabase {
  const database = new DatabaseSync(path);
  database.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  const directory = projectFile("netlify", "database", "migrations");
  for (const file of readdirSync(directory).sort()) database.exec(readFileSync(join(directory, file), "utf8"));
  return {
    kind: "sqlite",
    query: <T>(sql: string, parameters: Value[] = []) =>
      Promise.resolve(database.prepare(sql).all(...(parameters as SQLInputValue[])).map((r) => ({ ...r })) as T[]),
  };
}

export function workflow(): Promise<WorkflowDatabase> {
  instance ??= process.env.NETLIFY_DB_URL
    ? postgres()
    : Promise.resolve().then(() => {
        // Lambda's disk is read-only and not shared, so saving there would lose decisions silently.
        if (process.env.AWS_LAMBDA_FUNCTION_NAME) throw new HttpError(503, "no_database", "Decisions cannot be saved right now because the database is not connected");
        const path = process.env.WORKFLOW_DB ?? projectFile("data", "workflow.db");
        if (path !== ":memory:") mkdirSync(join(path, ".."), { recursive: true });
        return openSqlite(path);
      });
  instance.catch(() => (instance = undefined));
  return instance;
}
