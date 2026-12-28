import { describe, expect, it } from "vitest";
import type { DraftOrder, RecommendationRow } from "../../shared/schemas.ts";
import { visitor } from "./client.ts";

const pending = async (v: ReturnType<typeof visitor>) =>
  (await v.json<{ items: RecommendationRow[] }>("GET", "/recommendations")).items.filter((r) => r.state === "pending");

describe("recommendation to purchase order", () => {
  it("approves, edits, drafts and finalises only with a decision", async () => {
    const me = visitor();
    const [first, second] = await pending(me);
    const approved = await me.json<RecommendationRow>("POST", `/recommendations/${first!.sku}/decision`, { action: "approve", quantity: first!.orderQuantity + 24, note: "Promotion next week" });
    expect(approved).toMatchObject({ state: "approved", quantity: first!.orderQuantity + 24, orderQuantity: first!.orderQuantity });
    expect(await me.json("POST", `/recommendations/${second!.sku}/decision`, { action: "reject" })).toMatchObject({ state: "rejected" });

    const { items } = await me.json<{ items: DraftOrder[] }>("POST", "/purchase-orders", { lines: [{ sku: first!.sku, quantity: approved.quantity }] });
    expect(items[0]).toMatchObject({ status: "draft", supplier: first!.supplier, source: "recommendations" });

    // A draft is not an order: it must not count as incoming stock yet.
    const incoming = async () => (await me.json("GET", `/products/${first!.sku}`)).product.incoming as number;
    const before = await incoming();
    expect(before).toBe(first!.incoming);

    const order = await me.json<DraftOrder>("POST", `/purchase-orders/${items[0]!.id}/decision`, { action: "approve", items: [{ sku: first!.sku, quantity: 480 }] });
    expect(order).toMatchObject({ status: "approved", items: [{ quantity: 480 }] });
    expect(await incoming()).toBe(before + 480);

    const again = await me.send("POST", `/purchase-orders/${order.id}/decision`, { action: "reject" });
    expect(again.status).toBe(409);
    const actions = (await me.json("GET", "/history")).items.map((h: { action: string }) => h.action);
    expect(actions).toEqual(["approved", "drafted", "rejected", "approved"]);
  });

  it("refuses a second draft for a product that is already waiting", async () => {
    const me = visitor();
    const [row] = await pending(me);
    const lines = [{ sku: row!.sku, quantity: row!.orderQuantity }];
    expect((await me.send("POST", "/purchase-orders", { lines })).status).toBe(200);
    expect((await me.send("POST", "/purchase-orders", { lines })).status).toBe(409);
    expect((await me.send("POST", `/recommendations/${row!.sku}/decision`, { action: "reject" })).status).toBe(409);
  });

  it("groups a draft per supplier and frees the products when it is rejected", async () => {
    const me = visitor();
    const rows = await pending(me);
    const suppliers = new Set(rows.map((r) => r.supplier));
    const { items } = await me.json<{ items: DraftOrder[] }>("POST", "/purchase-orders", { lines: rows.map((r) => ({ sku: r.sku, quantity: r.quantity })) });
    expect(items).toHaveLength(suppliers.size);
    await me.send("POST", `/purchase-orders/${items[0]!.id}/decision`, { action: "reject" });
    const states = (await me.json<{ items: RecommendationRow[] }>("GET", "/recommendations")).items.filter((r) => r.draftOrderId === items[0]!.id).map((r) => r.state);
    expect(new Set(states)).toEqual(new Set(["rejected"]));
  });

  it("keeps visitors apart", async () => {
    const [me, other] = [visitor(), visitor()];
    const [row] = await pending(me);
    const { items } = await me.json<{ items: DraftOrder[] }>("POST", "/purchase-orders", { lines: [{ sku: row!.sku, quantity: 12 }] });
    expect((await other.json("GET", "/purchase-orders")).items).toEqual([]);
    expect((await other.send("POST", `/purchase-orders/${items[0]!.id}/decision`, { action: "approve" })).status).toBe(404);
  });

  it.each([[{ action: "approve", quantity: 0 }], [{ action: "approve", quantity: 2.5 }], [{ action: "approve", orderDate: "2001-01-01" }], [{ action: "buy" }]])(
    "rejects invalid decision %j", async (body) => {
      const me = visitor();
      const [row] = await pending(me);
      expect((await me.send("POST", `/recommendations/${row!.sku}/decision`, body)).status).toBe(422);
    });
});

describe("CSV export", () => {
  it("contains every recommendation and defuses formulas", async () => {
    const me = visitor();
    const rows = await pending(me);
    await me.send("POST", `/recommendations/${rows[0]!.sku}/decision`, { action: "approve", note: '=HYPERLINK("http://x")' });
    const response = await me.send("GET", "/recommendations.csv");
    expect(response.headers.get("content-type")).toContain("text/csv");
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
    expect(text.startsWith("\uFEFFProduct ID,")).toBe(true);
    expect(text.trim().split("\r\n")).toHaveLength(rows.length + 1);
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
  });

  it("exports one draft order", async () => {
    const me = visitor();
    const [row] = await pending(me);
    const { items } = await me.json<{ items: DraftOrder[] }>("POST", "/purchase-orders", { lines: [{ sku: row!.sku, quantity: 36 }] });
    const text = await (await me.send("GET", `/purchase-orders/${items[0]!.id}/export`)).text();
    expect(text).toContain(`,${row!.sku},`);
    expect(text).toContain(",36,");
  });
});
