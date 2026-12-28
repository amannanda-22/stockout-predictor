/** Runs the Python pipeline from the local app's "Run pipeline" button. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { HttpError } from "./errors.ts";
import { projectFile } from "./files.ts";

let running = false;

export async function runPipeline(): Promise<{ message: string }> {
  if (running) throw new HttpError(409, "already_running", "The pipeline is already running");
  running = true;
  const local = projectFile(".venv", "Scripts", "python.exe");
  const python = process.env.PYTHON ?? (existsSync(local) ? local : "python");
  try {
    return await new Promise((resolve, reject) => {
      execFile(python, ["run_pipeline.py", "--trigger", "manual"], { cwd: projectFile(), timeout: 600_000 }, (error, stdout, stderr) => {
        if (!error) return resolve({ message: stdout.trim().split("\n").at(-1) ?? "Finished" });
        console.error(stderr);
        reject(new HttpError(503, "pipeline_failed", `The pipeline stopped: ${stderr.trim().split("\n").at(-1) || error.message}`));
      });
    });
  } finally {
    running = false;
  }
}
