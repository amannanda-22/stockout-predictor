import { randomUUID } from "node:crypto";
import app from "../../server/app.ts";
import type { AssistantEvent } from "../../shared/schemas.ts";

/** Calls the API in-process as one visitor. */
export function visitor(id: string | null = randomUUID()) {
  const send = async (method: string, path: string, body?: unknown) =>
    app.request(`/api${path}`, {
      method,
      headers: { ...(id ? { "x-workspace": id } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
  const events = async (path: string, body: unknown): Promise<AssistantEvent[]> =>
    (await (await send("POST", path, body)).text()).trim().split("\n").map((line) => JSON.parse(line) as AssistantEvent);
  return {
    id,
    send,
    json: async <T = any>(method: string, path: string, body?: unknown): Promise<T> => (await send(method, path, body)).json() as Promise<T>,
    ask: (question: string, threadId: string = randomUUID()) => events("/assistant", { question, threadId }),
    resume: (threadId: string, decisions: unknown) => events("/assistant/resume", { threadId, decisions }),
  };
}

export const find = <T extends AssistantEvent["type"]>(events: AssistantEvent[], type: T) =>
  events.filter((e): e is Extract<AssistantEvent, { type: T }> => e.type === type);
