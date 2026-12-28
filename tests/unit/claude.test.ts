/** The Claude path, against a local stand-in for the API. No real model is called here. */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { find, visitor } from "./client.ts";

type Body = Record<string, any>;
const seen: { headers: Record<string, unknown>; body: Body }[] = [];
let answers: ((body: Body) => { status?: number; content?: unknown[]; stop?: string })[] = [];
let server: Server;

beforeAll(async () => {
  server = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => (text += part)).on("end", () => {
      const body = JSON.parse(text) as Body;
      seen.push({ headers: request.headers, body });
      const { status = 200, content = [], stop = "end_turn" } = answers.shift()?.(body) ?? { status: 500 };
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(status === 200
        ? { id: "msg_test", type: "message", role: "assistant", model: body.model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
        : { type: "error", error: { type: "invalid_request_error", message: "stand-in failure" } }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  vi.stubEnv("ASSISTANT_LLM", "on");
  vi.stubEnv("ANTHROPIC_API_KEY", "test-only");
  vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});
beforeEach(() => void (seen.length = 0));

const thinking = { type: "thinking", thinking: "", signature: "opaque" };

it("runs the tools Claude asks for and returns its answer", async () => {
  answers = [
    () => ({ stop: "tool_use", content: [thinking, { type: "tool_use", id: "t1", name: "calculate_reorder_quantity", input: { limit: 3 } }] }),
    () => ({ content: [{ type: "text", text: "Order **three** products." }] }),
  ];
  const events = await visitor().ask("What should I order?");
  expect(find(events, "start")[0]).toMatchObject({ mode: "claude" });
  expect(find(events, "tool_end").map((e) => [e.name, e.ok])).toEqual([["calculate_reorder_quantity", true]]);
  expect(find(events, "answer")[0]).toMatchObject({ mode: "claude", text: "Order **three** products." });

  const [first, second] = seen;
  expect(first!.body.tools).toHaveLength(7);
  expect(first!.body.fallbacks).toBe("default");
  expect(first!.headers["anthropic-beta"]).toContain("server-side-fallback");
  // The history only grows, and the thinking block goes back untouched.
  expect(second!.body.messages[0]).toEqual(first!.body.messages[0]);
  expect(second!.body.messages[1].content[0]).toEqual(thinking);
  const result = second!.body.messages[2].content[0];
  expect(result).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
  expect(JSON.stringify(result.content)).toContain("recommended_quantity");
});

it("reports a bad tool call to Claude instead of failing", async () => {
  answers = [
    () => ({ stop: "tool_use", content: [{ type: "tool_use", id: "t1", name: "get_stockout_risk", input: { within_days: -4 } }] }),
    (body) => ({ content: [{ type: "text", text: String(body.messages[2].content[0].is_error) }] }),
  ];
  const events = await visitor().ask("Risk?");
  expect(find(events, "tool_end")[0]!.ok).toBe(false);
  expect(find(events, "answer")[0]!.text).toBe("true");
});

it("cannot approve its own draft", async () => {
  const me = visitor();
  const { items } = await me.json("GET", "/recommendations");
  const thread = randomUUID();
  answers = [() => ({ stop: "tool_use", content: [{ type: "tool_use", id: "t1", name: "generate_purchase_order_draft", input: { lines: [{ sku: items[0].sku }] } }] })];
  const events = await me.ask("Draft an order", thread);
  const { order } = find(events, "approval")[0]!;
  expect(order).toMatchObject({ status: "draft", source: "assistant" });
  expect(seen).toHaveLength(1);
  await me.resume(thread, [{ id: order.id, action: "approve" }]);
  expect((await me.json("GET", "/purchase-orders")).items[0]).toMatchObject({ id: order.id, status: "approved" });
  expect(seen).toHaveLength(1);
});

it("falls back to labelled rules when the API fails", async () => {
  answers = [() => ({ status: 400 })];
  const events = await visitor().ask("Which products should I reorder?");
  expect(find(events, "start").at(-1)).toMatchObject({ mode: "rules", notice: expect.stringContaining("rule-based") });
  expect(find(events, "answer")[0]).toMatchObject({ mode: "rules" });
});
