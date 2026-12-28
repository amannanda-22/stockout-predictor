/** One purchase-order draft with the only controls that can finalise it. */
import { Check, Download, Printer } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { DraftOrder } from "../../shared/schemas.ts";
import { download } from "../lib/api.ts";
import { count, fullDay, moment, money, plural } from "../lib/format.ts";
import { Button, buttonClass, Field, toast } from "./ui.tsx";

export interface OrderDecision {
  action: "approve" | "reject";
  items?: { sku: string; quantity: number }[];
  orderDate?: string;
  note?: string;
}

export const ORDER_STATE = { draft: "Waiting for your decision", approved: "Approved", rejected: "Rejected" } as const;

export function OrderCard({ order, today, onDecide, busy }: { order: DraftOrder; today: string; onDecide: (decision: OrderDecision) => void; busy: boolean }) {
  const open = order.status === "draft";
  const [quantities, setQuantities] = useState<Record<string, string>>(() => Object.fromEntries(order.items.map((i) => [i.sku, String(i.quantity)])));
  const [date, setDate] = useState(order.orderDate);
  const [note, setNote] = useState(order.note);
  const parsed = order.items.map((i) => ({ sku: i.sku, quantity: /^\d+$/.test(quantities[i.sku]!) ? Number(quantities[i.sku]) : NaN }));
  const wrong = parsed.some((i) => Number.isNaN(i.quantity) || i.quantity > 100_000);
  const none = !wrong && parsed.every((i) => i.quantity === 0);
  const units = open && !wrong ? parsed.reduce((sum, i) => sum + i.quantity, 0) : order.items.reduce((sum, i) => sum + i.quantity, 0);
  const value = order.items.reduce((sum, i, n) => sum + (open && !wrong ? parsed[n]!.quantity : i.quantity) * i.unitPrice, 0);
  return (
    <article className="rounded-xl border border-line bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-line px-4 py-3.5 sm:px-5">
        <div>
          <h3 className="text-base">{order.supplier}</h3>
          <p className="text-sm text-soft"><span className="num">{order.id}</span>, drafted {order.source === "assistant" ? "by the assistant" : "from recommendations"} on {moment(order.createdAt)}</p>
        </div>
        <p className="flex items-center gap-2 text-sm font-medium">
          <span className="size-2 rounded-full" style={{ background: { draft: "var(--watch)", approved: "var(--healthy)", rejected: "var(--soft)" }[order.status] }} />{ORDER_STATE[order.status]}
        </p>
      </header>
      <ul className="divide-y divide-line px-4 sm:px-5">
        {order.items.map((item) => (
          <li key={item.sku} className="grid grid-cols-[1fr_auto] items-start gap-x-5 gap-y-1 py-3">
            <div className="min-w-0">
              <p className="font-medium">{item.name}</p>
              <p className="mt-0.5 text-sm text-soft">{item.rationale}</p>
            </div>
            {open ? (
              <div className="grid justify-items-end gap-1">
                <input
                  aria-label={`Quantity of ${item.name}`} inputMode="numeric" value={quantities[item.sku]} aria-invalid={Number.isNaN(parsed.find((x) => x.sku === item.sku)!.quantity) || undefined}
                  onChange={(e) => setQuantities({ ...quantities, [item.sku]: e.target.value.trim() })} className="field num w-24 text-right"
                />
                {Number(quantities[item.sku]) !== item.recommendedQuantity && item.recommendedQuantity > 0 && <span className="text-[0.8125rem] text-soft">Recommended {count(item.recommendedQuantity)}</span>}
              </div>
            ) : <span className="num font-medium">{count(item.quantity)}</span>}
          </li>
        ))}
      </ul>
      {open && (
        <div className="grid gap-4 border-t border-line px-4 py-4 sm:grid-cols-[11rem_1fr] sm:px-5">
          <Field label="Order date" hint={`Arrives around ${fullDay(order.expectedDate)} if ordered ${fullDay(order.orderDate)}`}>{(props) => <input {...props} type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} className="field" />}</Field>
          <Field label="Note">{(props) => <textarea {...props} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className="field h-auto py-2" />}</Field>
        </div>
      )}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3.5 sm:px-5">
        <p className="text-sm text-soft">
          {plural(units, "unit")}, {money(value)} at selling price{!open && `. Order date ${fullDay(order.orderDate)}, expected ${fullDay(order.expectedDate)}`}
          {!open && order.note && <span className="block whitespace-pre-line">Note: {order.note}</span>}
          {(wrong || none) && <span role="alert" className="block text-critical-text">{wrong ? "Use whole numbers up to 100,000. Enter 0 to leave a product out." : "Keep at least one product, or reject the draft."}</span>}
        </p>
        <div className="flex flex-wrap gap-2">
          {open ? (
            <>
              <Button look="danger" busy={busy} onClick={() => onDecide({ action: "reject" })}>Reject</Button>
              <Button look="primary" busy={busy} disabled={wrong || none || !date} onClick={() => onDecide({ action: "approve", items: parsed, orderDate: date, note })}><Check size={16} aria-hidden="true" /> Approve order</Button>
            </>
          ) : order.status === "approved" && (
            <>
              <Button size="sm" onClick={() => void download(`/purchase-orders/${order.id}/export`).then((name) => toast(`Saved ${name}`), (e: Error) => toast(e.message, true))}><Download size={15} aria-hidden="true" /> CSV</Button>
              <Link to={`/print/${order.id}`} className={buttonClass("secondary", "sm")}><Printer size={15} aria-hidden="true" /> Print</Link>
            </>
          )}
        </div>
      </footer>
    </article>
  );
}
