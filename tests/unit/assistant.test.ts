import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProductRow } from "../../shared/schemas.ts";
import { assistantEvent } from "../../shared/schemas.ts";
import { find, visitor } from "./client.ts";

const tools = (events: Parameters<typeof find>[0]) => find(events, "tool_end").map((e) => e.name);

describe("questions", () => {
  it.each([
    ["Which products should I reorder this week?", ["calculate_reorder_quantity"]],
    ["Which products may stock out within the next seven days?", ["get_stockout_risk"]],
    ["Show products with excess inventory.", ["get_inventory_status"]],
    ["Which A-class products require attention?", ["get_abc_xyz_classification", "calculate_reorder_quantity"]],
    ["What happens if supplier lead time increases by 5 days?", ["calculate_reorder_quantity"]],
    ["Which products have unstable demand?", ["get_abc_xyz_classification"]],
    ["How long do suppliers take to deliver?", ["get_supplier_lead_time"]],
  ])("%s", async (question, expected) => {
    const events = await visitor().ask(question);
    for (const event of events) assistantEvent.parse(event);
    expect(find(events, "start")[0]).toMatchObject({ mode: "rules" });
    expect(tools(events)).toEqual(expected);
    expect(find(events, "tool_end").every((e) => e.ok)).toBe(true);
    expect(find(events, "answer")[0]!.text.length).toBeGreaterThan(40);
    expect(events.at(-1)!.type).toBe("done");
  });

  it("explains one product with its real numbers", async () => {
    const me = visitor();
    const { items } = await me.json<{ items: ProductRow[] }>("GET", "/products?pageSize=1");
    const events = await me.ask(`Why is ${items[0]!.sku} at high risk?`);
    expect(tools(events)).toEqual(["get_stockout_risk", "get_demand_forecast", "get_abc_xyz_classification"]);
    const { text } = find(events, "answer")[0]!;
    expect(text).toContain(items[0]!.name);
    expect(text).toContain(`${items[0]!.abc}${items[0]!.xyz}`);
  });

  it("reports the same reorder total as the recommendations endpoint", async () => {
    const me = visitor();
    const { items } = await me.json("GET", "/recommendations");
    const units = items.reduce((sum: number, r: ProductRow) => sum + r.orderQuantity, 0);
    const [answer] = find(await me.ask("What should I reorder?"), "answer");
    expect(answer!.text).toContain(`${items.length} products should be ordered now, ${units.toLocaleString("en-GB")} units`);
  });

  it("says what it can do when it does not understand", async () => {
    const events = await visitor().ask("Tell me a joke");
    expect(tools(events)).toEqual([]);
    expect(find(events, "answer")[0]!.text).toContain("I can answer questions about this inventory");
  });
});

describe("human approval", () => {
  async function draft() {
    const me = visitor();
    const thread = randomUUID();
    const { items } = await me.json("GET", "/recommendations");
    const events = await me.ask(`Draft a purchase order for ${items[0].sku}`, thread);
    return { me, thread, events, order: find(events, "approval")[0]!.order };
  }

  it("pauses the graph with the draft and creates no final order", async () => {
    const { me, thread, events, order } = await draft();
    expect(tools(events)).toEqual(["calculate_reorder_quantity", "generate_purchase_order_draft"]);
    expect(order).toMatchObject({ status: "draft", source: "assistant" });
    expect(order.items[0]!.rationale).toContain("reorder point");
    const blocked = await me.ask("What should I reorder?", thread);
    expect(find(blocked, "error")[0]!.message).toContain("Approve or reject");
  });

  it("resumes from the stored checkpoint with an edited quantity", async () => {
    const { me, thread, order } = await draft();
    const events = await me.resume(thread, [{ id: order.id, action: "approve", items: [{ sku: order.items[0]!.sku, quantity: 600 }] }]);
    expect(find(events, "answer")[0]!.text).toContain("approved with 600 units");
    const { items } = await me.json("GET", "/purchase-orders");
    expect(items[0]).toMatchObject({ id: order.id, status: "approved", items: [{ quantity: 600 }] });
    expect(find(await me.resume(thread, [{ id: order.id, action: "approve" }]), "error")).toHaveLength(1);
  });

  it("rejects", async () => {
    const { me, thread, order } = await draft();
    await me.resume(thread, [{ id: order.id, action: "reject" }]);
    expect((await me.json("GET", "/purchase-orders")).items[0].status).toBe("rejected");
  });

  it("does not let another visitor approve", async () => {
    const { thread, order } = await draft();
    expect(find(await visitor().resume(thread, [{ id: order.id, action: "approve" }]), "error")).toHaveLength(1);
  });
});
