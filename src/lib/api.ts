/** API client: typed requests, a small shared cache, and the visitor's private workspace id. */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { z } from "zod";
import { assistantEvent, errorSchema, type AssistantEvent } from "../../shared/schemas.ts";

const KEY = "stockout-workspace";
let workspace = localStorage.getItem(KEY);

export const hasWorkspace = () => workspace !== null;

/** Nothing is stored about a visitor until they save something. */
function ensureWorkspace(): string {
  if (!workspace) localStorage.setItem(KEY, (workspace = crypto.randomUUID()));
  return workspace;
}

export function forgetWorkspace() {
  localStorage.removeItem(KEY);
  workspace = null;
  invalidate();
}

export class ApiError extends Error {
  constructor(message: string, public code: string, public fields: Record<string, string> = {}) {
    super(message);
  }
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const id = method === "GET" || path === "/simulate" || path.startsWith("/forecasts/") ? workspace : ensureWorkspace();
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(id ? { "x-workspace": id } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("The server cannot be reached. Check your connection and try again.", "offline");
  }
  if (response.ok) return response;
  const parsed = errorSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new ApiError(`The server answered with an error (${response.status}). Try again in a moment.`, "http");
  throw new ApiError(parsed.data.error.message, parsed.data.error.code, parsed.data.error.fields);
}

export async function request<T extends z.ZodType>(method: string, path: string, schema: T, body?: unknown): Promise<z.output<T>> {
  return schema.parse(await (await send(method, path, body)).json());
}

// ---- Cache --------------------------------------------------------------------------------------------------------
interface Entry {
  data?: unknown;
  error?: Error;
  stale: boolean;
  loading: boolean;
}
const EMPTY: Entry = { stale: true, loading: true };
const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

async function load(path: string, schema: z.ZodType) {
  const before = cache.get(path);
  cache.set(path, { ...before, stale: false, loading: true });
  notify();
  try {
    const data = await request("GET", path, schema);
    cache.set(path, { data, stale: false, loading: false });
  } catch (error) {
    cache.set(path, { data: before?.data, error: error as Error, stale: false, loading: false });
  }
  notify();
}

/** Marks everything as out of date. Visible data stays on screen while it reloads. */
export function invalidate() {
  for (const [path, entry] of cache) cache.set(path, { ...entry, stale: true });
  notify();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useResource<T extends z.ZodType>(path: string | null, schema: T) {
  const entry = useSyncExternalStore(subscribe, () => (path === null ? EMPTY : (cache.get(path) ?? EMPTY)));
  useEffect(() => {
    const current = path === null ? undefined : cache.get(path);
    if (path !== null && (!current || current.stale)) void load(path, schema);
  }, [path, schema, entry]);
  const retry = useCallback(() => path !== null && void load(path, schema), [path, schema]);
  return { data: entry.data as z.output<T> | undefined, error: entry.data ? undefined : entry.error, loading: entry.loading, retry };
}

// ---- Files and streams --------------------------------------------------------------------------------------------
export async function download(path: string) {
  const response = await send("GET", path);
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "export.csv";
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await response.blob()), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  return name;
}

export async function streamAssistant(path: "/assistant" | "/assistant/resume", body: unknown, onEvent: (event: AssistantEvent) => void) {
  const reader = (await send("POST", path, body)).body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += value ?? "";
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) if (line) onEvent(assistantEvent.parse(JSON.parse(line)));
    if (done) return;
  }
}
