/**
 * The assistant as a LangGraph state machine.
 *
 *   think -> act -> think ... -> answer
 *              \-> approval (pauses here until a person decides) -> answer
 *
 * `think` is either Claude or the rule-based planner. Both choose among the same
 * tools and both pass through the same approval gate. No tool can finalise an
 * order: only the approval node does, and only with a decision sent by the user.
 */
import Anthropic from "@anthropic-ai/sdk";
import { Annotation, Command, END, interrupt, START, StateGraph, type LangGraphRunnableConfig } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { orderDecisionInput, type AssistantEvent, type DraftOrder } from "../../shared/schemas.ts";
import { catalogue } from "../lib/catalogue.ts";
import { DatabaseSaver } from "../lib/checkpointer.ts";
import { HttpError } from "../lib/errors.ts";
import { decideOrder, draftOrders } from "../lib/workspace.ts";
import { compose, plan, type Call, type Finished } from "./rules.ts";
import { isToolName, runTool, toolSchemas, type ToolName } from "./tools.ts";

const MODEL = process.env.ANTHROPIC_MODEL || "claude-opus-5-6";
const MAX_ROUNDS = 6;
type Message = Anthropic.Beta.BetaMessageParam;

export const approvalInput = z.array(orderDecisionInput.extend({ id: z.string() })).min(1);
type Approval = z.infer<typeof approvalInput>;

const last = <T>(initial: () => T) => Annotation<T>({ reducer: (_old, next) => next, default: initial });
const State = Annotation.Root({
  workspaceId: last(() => ""),
  mode: last<"claude" | "rules">(() => "rules"),
  question: last(() => ""),
  messages: Annotation<Message[]>({ reducer: (old, next) => old.concat(next), default: () => [] }),
  calls: last<Call[]>(() => []),
  finished: last<Finished[]>(() => []),
  skus: last<string[]>(() => []),
  orderIds: last<string[]>(() => []),
  rounds: last(() => 0),
});
type AgentState = typeof State.State;

/** Netlify can inject an Anthropic key by itself, so the paid path needs an explicit opt-in. */
export const claudeEnabled = () => process.env.ASSISTANT_LLM === "on" && Boolean(process.env.ANTHROPIC_API_KEY);

const SYSTEM = `You are the inventory assistant inside Stock-out Predictor, used by a retail buyer. Answer from tool results only and never estimate a figure yourself.

Today's date in the application is the business_date returned by the tools, which replays a 2011 dataset. Sales are real; stock levels, suppliers and lead times are simulated. Forecasts and stock-out dates are estimates, so describe them that way.

You can prepare a purchase-order draft with generate_purchase_order_draft when the user asks for an order. That pauses for their decision. You cannot place an order, and you must not say one has been placed.

Reply in the user's language. Lead with the answer, keep it under 150 words, name products in **bold**, and use a short list when comparing several.`;

const definitions: Anthropic.Beta.BetaTool[] = Object.entries(toolSchemas).map(([name, tool]) => ({
  name,
  description: tool.description,
  input_schema: z.toJSONSchema(tool.schema) as Anthropic.Beta.BetaTool.InputSchema,
}));

const emit = (config: LangGraphRunnableConfig, event: AssistantEvent) => config.writer?.(event);

async function think(state: AgentState, config: LangGraphRunnableConfig): Promise<Partial<AgentState>> {
  if (state.mode === "claude" && state.rounds < MAX_ROUNDS) {
    const reply = await new Anthropic({ timeout: 45_000, maxRetries: 1 }).beta.messages.create({
      model: MODEL,
      max_tokens: 16_000,
      system: SYSTEM,
      cache_control: { type: "ephemeral" },
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      tools: definitions,
      messages: state.messages,
    });
    // The reply is stored whole: thinking blocks must go back unchanged.
    const messages: Message[] = [{ role: "assistant", content: reply.content }];
    if (reply.stop_reason === "tool_use") {
      const calls = reply.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name as ToolName, input: b.input as Record<string, unknown> }));
      return { messages, calls, rounds: state.rounds + 1 };
    }
    const text = reply.content.filter((b) => b.type === "text").map((b) => b.text).join("\n\n").trim();
    emit(config, { type: "answer", mode: "claude", skus: state.skus.slice(0, 12), text: reply.stop_reason === "refusal" || !text ? "I can't help with that. Ask me about stock, demand or orders." : text });
    return { messages, calls: [], rounds: state.rounds + 1 };
  }
  const data = await catalogue();
  const calls = state.rounds < MAX_ROUNDS ? plan(state.question, data, state.finished).map((c) => ({ ...c, id: randomUUID() })) : [];
  if (!calls.length) emit(config, { type: "answer", mode: "rules", skus: state.skus.slice(0, 12), text: compose(state.question, data, state.finished) });
  return { calls, rounds: state.rounds + 1 };
}

async function act(state: AgentState, config: LangGraphRunnableConfig): Promise<Partial<AgentState>> {
  const finished: Finished[] = [];
  const orderIds: string[] = [];
  let skus = state.skus;
  for (const call of state.calls) {
    emit(config, { type: "tool_start", id: call.id, name: call.name, input: call.input });
    const started = performance.now();
    let ok = true;
    let summary: string;
    let data: unknown;
    try {
      if (!isToolName(call.name)) throw new HttpError(404, "not_found", `There is no tool called ${String(call.name)}`);
      const result = await runTool(call.name, call.input, state.workspaceId);
      ({ data, summary } = result);
      if (result.skus.length) skus = result.skus;
      orderIds.push(...(result.orders ?? []).map((o) => o.id));
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      ok = false;
      summary = error.message;
      data = { error: error.message };
    }
    finished.push({ ...call, ok, data });
    emit(config, { type: "tool_end", id: call.id, name: call.name, ok, summary, milliseconds: Math.round(performance.now() - started) });
  }
  const results: Message = {
    role: "user",
    content: finished.map((f) => ({ type: "tool_result", tool_use_id: f.id, is_error: !f.ok, content: JSON.stringify(f.data) })),
  };
  return { finished: state.finished.concat(finished), skus, orderIds, calls: [], messages: state.mode === "claude" ? [results] : [] };
}

/** Stops the graph until the user approves, edits or rejects each draft. */
async function approval(state: AgentState, config: LangGraphRunnableConfig): Promise<Partial<AgentState>> {
  const decisions = approvalInput.parse(interrupt({ orderIds: state.orderIds })) as Approval;
  const outcomes: DraftOrder[] = [];
  for (const id of state.orderIds) {
    const decision = decisions.find((d) => d.id === id);
    if (!decision) throw new HttpError(422, "invalid", `Decide on ${id} as well`);
    outcomes.push(await decideOrder(state.workspaceId, id, decision));
  }
  const words = outcomes.map((o) =>
    o.status === "approved"
      ? `**${o.id}** for ${o.supplier} is approved with ${o.items.reduce((s, i) => s + i.quantity, 0).toLocaleString("en-GB")} units. It now counts as incoming stock. Export it from Purchase orders to send it to the supplier: this app never sends orders itself.`
      : `**${o.id}** for ${o.supplier} is rejected. Its products are back to needing a decision.`);
  const text = words.join("\n\n");
  emit(config, { type: "answer", mode: state.mode, skus: [], text });
  return { orderIds: [], messages: state.mode === "claude" ? [{ role: "user", content: `[The user decided in the interface] ${text}` }] : [] };
}

const graph = new StateGraph(State)
  .addNode("think", think)
  .addNode("act", act)
  .addNode("approval", approval)
  .addEdge(START, "think")
  .addConditionalEdges("think", (s) => (s.calls.length ? "act" : END), ["act", END])
  .addConditionalEdges("act", (s) => (s.orderIds.length ? "approval" : "think"), ["approval", "think"])
  .addEdge("approval", END)
  .compile({ checkpointer: new DatabaseSaver() });

async function* follow(input: unknown, threadId: string, workspaceId: string): AsyncGenerator<AssistantEvent> {
  const config = { configurable: { thread_id: `${workspaceId}:${threadId}` } };
  const stream = await graph.stream(input as Parameters<typeof graph.stream>[0], { ...config, streamMode: "custom" as const, durability: "exit" as const, recursionLimit: 30 });
  for await (const event of stream) yield event as AssistantEvent;
  const { next, values } = await graph.getState(config);
  if (next.includes("approval")) {
    const waiting = (await draftOrders(workspaceId)).filter((o) => (values as AgentState).orderIds.includes(o.id));
    for (const order of waiting) yield { type: "approval", order };
  }
  yield { type: "done" };
}

export async function* ask(question: string, threadId: string, workspaceId: string): AsyncGenerator<AssistantEvent> {
  const config = { configurable: { thread_id: `${workspaceId}:${threadId}` } };
  const before = await graph.getState(config);
  if (before.next.includes("approval")) throw new HttpError(409, "approval_pending", "Approve or reject the draft above before asking something else");
  const mode = claudeEnabled() ? "claude" : "rules";
  yield { type: "start", threadId, mode, notice: null };
  const input = { workspaceId, question, messages: [{ role: "user" as const, content: question }], calls: [], finished: [], skus: [], orderIds: [], rounds: 0 };
  try {
    yield* follow({ ...input, mode }, threadId, workspaceId);
  } catch (error) {
    if (mode === "rules" || !(error instanceof Anthropic.APIError)) throw error;
    console.error("Claude request failed:", error.status, error.message);
    yield { type: "start", threadId, mode: "rules", notice: "Claude is not available right now, so this answer is rule-based." };
    // A fresh thread, because the failed one ends in a question Claude never answered.
    yield* follow({ ...input, mode: "rules", messages: [] }, `${threadId}-rules-${Date.now()}`, workspaceId);
  }
}

export async function* resume(threadId: string, workspaceId: string, decisions: Approval): AsyncGenerator<AssistantEvent> {
  const { next } = await graph.getState({ configurable: { thread_id: `${workspaceId}:${threadId}` } });
  if (!next.includes("approval")) throw new HttpError(409, "nothing_pending", "There is no draft waiting for a decision in this conversation");
  yield* follow(new Command({ resume: decisions }), threadId, workspaceId);
}
