/**
 * Finds the project's data files from this module's own location. The working
 * directory is not reliable: Netlify may bundle the function one folder deeper.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function findRoot(): string {
  for (let folder = dirname(fileURLToPath(import.meta.url)); ; folder = dirname(folder)) {
    if (existsSync(join(folder, "sql", "xyz_segmentation.sql"))) return folder;
    if (folder === dirname(folder)) return process.cwd();
  }
}

const root = findRoot();
export const projectFile = (...path: string[]) => join(root, ...path);

/** Files the API cannot answer without, checked by /api/health. */
export const missingFiles = () => [["sql", "xyz_segmentation.sql"], ["artifacts", "backtest.csv.gz"], ["data", "snapshot", "stockout.db.gz"]]
  .map((path) => projectFile(...path)).filter((path) => !existsSync(path));
