import { ArrowLeft, Printer } from "lucide-react";
import { Link, useParams } from "react-router";
import { draftOrderList } from "../../shared/schemas.ts";
import { Mark } from "../components/brand.tsx";
import { ORDER_STATE } from "../components/order-card.tsx";
import { Button, buttonClass, Empty, Loaded } from "../components/ui.tsx";
import { useResource } from "../lib/api.ts";
import { count, fullDay, money, price } from "../lib/format.ts";
import { useTitle } from "../lib/hooks.ts";

export default function PrintOrder() {
  const { id } = useParams();
  useTitle(`Purchase order ${id}`);
  const orders = useResource("/purchase-orders", draftOrderList);
  return (
    <main data-theme="light" className="min-h-dvh">
      <div className="mx-auto max-w-3xl px-6 py-8">
        <div className="no-print mb-8 flex justify-between gap-3">
          <Link to="/app/reorder?tab=orders" className={buttonClass()}><ArrowLeft size={16} aria-hidden="true" /> Back to purchase orders</Link>
          <Button look="primary" onClick={() => print()}><Printer size={16} aria-hidden="true" /> Print</Button>
        </div>
        <Loaded resource={orders}>
          {({ items }) => {
            const order = items.find((o) => o.id === id);
            if (!order) return <Empty title={`There is no draft called ${id}`}>Drafts are private to the browser that created them.</Empty>;
            const total = order.items.reduce((sum, i) => sum + i.quantity * i.unitPrice, 0);
            return (
              <article className="bg-raised p-8 print:p-0">
                <header className="flex items-start justify-between gap-6 border-b-2 border-ink pb-6">
                  <div><p className="flex items-center gap-2 font-display font-semibold"><Mark /> Stock-out Predictor</p><h1 className="mt-5 text-2xl">Purchase order <span className="num">{order.id}</span></h1></div>
                  <p className="text-right text-sm">{ORDER_STATE[order.status]}<br /><span className="text-soft">Demonstration order. Not sent to any supplier.</span></p>
                </header>
                <dl className="grid grid-cols-3 gap-6 py-6 text-sm">
                  <div><dt className="text-soft">Supplier</dt><dd className="font-medium">{order.supplier}</dd></div>
                  <div><dt className="text-soft">Order date</dt><dd className="font-medium">{fullDay(order.orderDate)}</dd></div>
                  <div><dt className="text-soft">Expected</dt><dd className="font-medium">{fullDay(order.expectedDate)}</dd></div>
                </dl>
                <table className="w-full text-sm">
                  <thead><tr className="border-y border-ink text-left"><th className="py-2">Code</th><th>Product</th><th className="text-right">Quantity</th><th className="text-right">Selling price</th><th className="text-right">Value</th></tr></thead>
                  <tbody>{order.items.map((i) => <tr key={i.sku} className="border-b border-line"><td className="num py-2">{i.sku}</td><td>{i.name}</td><td className="num text-right">{count(i.quantity)}</td><td className="num text-right">{price(i.unitPrice)}</td><td className="num text-right">{money(i.quantity * i.unitPrice)}</td></tr>)}</tbody>
                  <tfoot><tr className="font-semibold"><td colSpan={2} className="py-3">Total</td><td className="num text-right">{count(order.items.reduce((sum, i) => sum + i.quantity, 0))}</td><td /><td className="num text-right">{money(total)}</td></tr></tfoot>
                </table>
                <p className="mt-3 text-[0.8125rem] text-soft">Values use the selling price, because the source data has no purchase cost.</p>
                {order.note && <p className="mt-6 text-sm whitespace-pre-line"><strong>Note.</strong> {order.note}</p>}
                <h2 className="mt-8 text-base">Why these quantities</h2>
                <ul className="mt-2 grid gap-2 text-sm">{order.items.map((i) => <li key={i.sku}><strong>{i.name}.</strong> {i.rationale}</li>)}</ul>
                <div className="mt-14 grid grid-cols-2 gap-10 text-sm"><p className="border-t border-ink pt-2">Approved by</p><p className="border-t border-ink pt-2">Date</p></div>
              </article>
            );
          }}
        </Loaded>
      </div>
    </main>
  );
}
