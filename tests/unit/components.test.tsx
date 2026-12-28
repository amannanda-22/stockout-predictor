import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decide, DEFAULT_POLICY, type Item } from "../../shared/inventory.ts";
import type { DraftOrder, Segments } from "../../shared/schemas.ts";
import { Calculation } from "../../src/components/calculation.tsx";
import { Conversation } from "../../src/components/assistant.tsx";
import { Matrix } from "../../src/components/matrix.tsx";
import { OrderCard } from "../../src/components/order-card.tsx";
import { chance, money } from "../../src/lib/format.ts";

beforeAll(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const order: DraftOrder = {
  id: "DR-TEST", supplierId: "S1", supplier: "Aldermoor Textiles", status: "draft", source: "assistant", orderDate: "2011-09-20", expectedDate: "2011-09-30",
  note: "", createdAt: "2026-12-28T10:00:00Z", decidedAt: null,
  items: [
    { sku: "20712", name: "Jumbo Bag Woodland Animals", quantity: 1032, recommendedQuantity: 1032, unitPrice: 2, rationale: "Below its reorder point." },
    { sku: "22384", name: "Lunch Bag Pink Polkadot", quantity: 100, recommendedQuantity: 100, unitPrice: 1.5, rationale: "Below its reorder point." },
  ],
};

describe("purchase order draft", () => {
  const show = () => {
    const onDecide = vi.fn();
    render(<MemoryRouter><OrderCard order={order} today="2011-09-20" busy={false} onDecide={onDecide} /></MemoryRouter>);
    return onDecide;
  };

  it("sends the edited quantities with the approval", async () => {
    const onDecide = show();
    const field = screen.getByLabelText("Quantity of Jumbo Bag Woodland Animals");
    await userEvent.clear(field);
    await userEvent.type(field, "500");
    expect(screen.getByText("Recommended 1,032")).toBeVisible();
    expect(screen.getByText(/600 units, £1,150 at selling price/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Approve order" }));
    expect(onDecide).toHaveBeenCalledWith({ action: "approve", items: [{ sku: "20712", quantity: 500 }, { sku: "22384", quantity: 100 }], orderDate: "2011-09-20", note: "" });
  });

  it.each([["-5"], ["1.5"], ["abc"], ["200000"]])("does not accept %s as a quantity", async (value) => {
    show();
    fireEvent.change(screen.getByLabelText("Quantity of Lunch Bag Pink Polkadot"), { target: { value } });
    expect(screen.getByRole("button", { name: "Approve order" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("whole numbers");
  });

  it("does not approve an order with nothing in it", () => {
    show();
    for (const item of order.items) fireEvent.change(screen.getByLabelText(`Quantity of ${item.name}`), { target: { value: "0" } });
    expect(screen.getByRole("button", { name: "Approve order" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
  });
});

describe("assistant", () => {
  it("shows the steps the server reports, then pauses for a decision", async () => {
    const lines = [
      { type: "start", threadId: "t", mode: "rules", notice: null },
      { type: "tool_start", id: "a", name: "generate_purchase_order_draft", input: { lines: [] } },
      { type: "tool_end", id: "a", name: "generate_purchase_order_draft", ok: true, milliseconds: 12, summary: "1 draft prepared" },
      { type: "approval", order },
      { type: "done" },
    ];
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      const body = url.endsWith("resume") ? [lines[0], { type: "answer", mode: "rules", text: "**DR-TEST** rejected.", skus: [] }, { type: "done" }] : lines;
      return new Response(body.map((l) => JSON.stringify(l)).join("\n"), { headers: { "content-type": "application/x-ndjson" } });
    });
    render(<MemoryRouter><Conversation suggestions={["Draft an order"]} today="2011-09-20" /></MemoryRouter>);
    await userEvent.click(screen.getByRole("button", { name: "Draft an order" }));
    expect(await screen.findByText("Preparing a purchase order draft")).toBeVisible();
    expect(screen.getByText("1 draft prepared")).toBeVisible();
    expect(screen.getByLabelText("Ask about your inventory")).toBeDisabled();
    await userEvent.click(await screen.findByRole("button", { name: "Reject" }));
    expect(await screen.findByText("DR-TEST", { selector: "strong:not(.num)" })).toBeVisible();
    expect(screen.getByText(/No language model was used/)).toBeVisible();
    expect(calls.map((c) => c.replace(/.*\/api/, ""))).toEqual(["/assistant", "/assistant/resume"]);
    vi.unstubAllGlobals();
  });
});

it("matrix reports the class that was chosen", async () => {
  const cells = (["A", "B", "C"] as const).flatMap((abc) => (["X", "Y", "Z"] as const).map((xyz) => ({ abc, xyz, products: 2, salesShare: 0.004, toReorder: 1 }))) as Segments["cells"];
  const onSelect = vi.fn();
  render(<Matrix cells={cells} selected="AX" onSelect={onSelect} />);
  expect(screen.getByRole("button", { name: /Class AX/ })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: "Class CZ: 2 products, under 1% of sales, 1 to order" }));
  expect(onSelect).toHaveBeenCalledWith("CZ");
});

it("shows a calculation that adds up line by line", () => {
  const item: Item = { forecast: Array(28).fill(10), sigmaDay: 6, gamma: 0.68, leadTimeMean: 10, leadTimeSd: 2, onHand: 40, inbound: [], packSize: 12, moq: 24 };
  const decision = decide(item, DEFAULT_POLICY);
  render(<Calculation decision={decision} inputs={item} policy={DEFAULT_POLICY} />);
  const value = (label: RegExp) => Number(screen.getByText(label).closest("tr")!.querySelector("td")!.textContent!.replace(/[^0-9]/g, ""));
  expect(value(/^Demand during the 10-day/)).toBe(100);
  expect(Math.abs(value(/^Demand during/) + value(/^Safety stock/) - value(/^Reorder point/))).toBeLessThanOrEqual(1);
  expect(Math.abs(value(/^Reorder point/) + value(/^Demand for the 28/) - value(/^Target/))).toBeLessThanOrEqual(1);
  expect(Math.abs(value(/^Target/) - 40 - value(/^Needed/))).toBeLessThanOrEqual(1);
  const quantity = value(/^Order, in packs of 12/);
  expect(quantity % 12).toBe(0);
  expect(quantity - value(/^Needed/)).toBeGreaterThanOrEqual(-1);
  expect(quantity - value(/^Needed/)).toBeLessThan(12);
});

it("formats extremes without overstating them", () => {
  expect(chance(0.9999)).toBe("over 99%");
  expect(chance(0)).toBe("under 1%");
  expect(money(4884.4)).toBe("£4,884");
});
