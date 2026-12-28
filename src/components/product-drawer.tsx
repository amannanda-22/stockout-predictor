import { MessagesSquare } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import type { Policy } from "../../shared/inventory.ts";
import { DEFAULT_SETTINGS, productDetail, settingsSchema, type ProductDetail, type Settings } from "../../shared/schemas.ts";
import { useResource } from "../lib/api.ts";
import { chance, count, day, decimal, fullDay, money, percent, price } from "../lib/format.ts";
import { useProductDrawer } from "../lib/hooks.ts";
import { Calculation } from "./calculation.tsx";
import { ChartPanel } from "./charts.tsx";
import { ForecastChart, forecastTable } from "./forecast-chart.tsx";
import { PlanReadout, ReorderTimeline, useOrderPlan } from "./timeline.tsx";
import { buttonClass, Button, Figure, Loaded, Overlay, OverlayHeader, Slider, StatusTag, StockBar } from "./ui.tsx";

export function ProductDrawer() {
  const { sku, open } = useProductDrawer();
  const resource = useResource(sku ? `/products/${encodeURIComponent(sku)}` : null, productDetail);
  const settings = useResource("/settings", settingsSchema);
  const detail = resource.data;
  return (
    <Overlay kind="drawer" open={sku !== null} onClose={() => open(null)} label={detail ? detail.product.name : "Product"}>
      <OverlayHeader
        onClose={() => open(null)} title={detail?.product.name ?? "Product"}
        note={detail && <span className="flex flex-wrap items-center gap-x-4 gap-y-1"><span className="num">{detail.product.sku}</span><span>{detail.product.category}</span><StatusTag status={detail.product.status} /></span>}
      />
      <div className="p-5 sm:p-6">
        <Loaded resource={resource}>{(data) => <Body key={data.product.sku} detail={data} settings={settings.data ?? DEFAULT_SETTINGS} />}</Loaded>
      </div>
    </Overlay>
  );
}

function Body({ detail, settings }: { detail: ProductDetail; settings: Settings }) {
  const { product: p, supplier } = detail;
  const start = { serviceLevel: settings.serviceLevel, coverDays: settings.coverDays, demandFactor: 1, leadTimeExtra: 0 };
  const [change, setChange] = useState<Partial<Policy>>({});
  const policy = useMemo(() => ({ ...start, ...change }), [settings, change]);
  const plan = useOrderPlan(detail, policy);
  const edited = Object.keys(change).length > 0;
  return (
    <div className="grid gap-8">
      <div>
        <p className="max-w-prose">{detail.rationale}</p>
        <StockBar row={p} className="mt-5 h-3" />
        <p className="mt-2 text-[0.8125rem] text-soft">Bar: stock on hand. Tick: reorder point. Full width: target level of {count(p.targetLevel)}.</p>
        <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <Figure label="In stock" value={count(p.onHand)} note={`${money(p.stockValue)} at selling price`} />
          <Figure label="On order" value={count(p.incoming)} note={p.incomingDate ? `Next ${day(p.incomingDate)}` : "Nothing coming"} />
          <Figure label="Days of cover" value={p.daysOfCover === null ? "None" : count(p.daysOfCover)} note={p.stockoutDate ? `Runs out ${day(p.stockoutDate)}` : "No stock-out in sight"} />
          <Figure label="Stock-out risk" value={chance(p.stockoutProbability)} note="Before a new order lands" />
        </dl>
      </div>

      <section>
        <h3 className="text-base">When to order</h3>
        <p className="mt-1 mb-3 text-sm text-soft">Drag the order date to see what waiting costs. This assumes demand follows the forecast.</p>
        <ReorderTimeline detail={detail} plan={plan} height={300} player />
        <div className="mt-2 text-sm"><PlanReadout detail={detail} plan={plan} /></div>
      </section>

      <div className="grid gap-8 sm:grid-cols-2">
        <section>
          <h3 className="mb-2 text-base">How much to order</h3>
          <Calculation decision={plan.decision} inputs={detail.inputs} policy={policy} />
        </section>
        <section>
          <div className="mb-2 flex h-8 items-center justify-between"><h3 className="text-base">What if</h3>{edited && <Button size="sm" look="ghost" onClick={() => setChange({})}>Reset</Button>}</div>
          <div className="grid gap-3">
            <Slider label="Demand" min={0.5} max={2} step={0.05} value={policy.demandFactor} format={(v) => `${v >= 1 ? "+" : "−"}${count(Math.abs(v - 1) * 100)}%`} onChange={(demandFactor) => setChange({ ...change, demandFactor })} />
            <Slider label="Longer lead time" min={0} max={30} value={policy.leadTimeExtra} format={(v) => `+${v} days`} onChange={(leadTimeExtra) => setChange({ ...change, leadTimeExtra })} />
            <Slider label="Service level" min={0.8} max={0.995} step={0.005} value={policy.serviceLevel} format={(v) => percent(v, 1)} onChange={(serviceLevel) => setChange({ ...change, serviceLevel })} />
          </div>
          <p className="mt-2 text-[0.8125rem] text-soft">Changes here are not saved. The defaults are in Settings.</p>
        </section>
      </div>

      <ChartPanel title="Daily demand" note={`Forecast by ${detail.profile.model}. ${detail.profile.reason}.`} table={forecastTable(detail)}><ForecastChart detail={detail} height={220} /></ChartPanel>

      <section className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        <div>
          <h3 className="mb-2 text-base">Supplier</h3>
          <p>{supplier.name}</p>
          <p className="text-soft">Delivers in {decimal(supplier.leadTimeMean)} days on average, give or take {decimal(supplier.leadTimeSd)}. Measured from {count(supplier.ordersReceived)} orders. Suppliers are simulated.</p>
          <p className="mt-2 text-soft">Sells for {price(p.unitPrice)}. Class {p.abc}{p.xyz}.</p>
        </div>
        <div>
          <h3 className="mb-2 text-base">Deliveries on the way</h3>
          {detail.inbound.length === 0 && <p className="text-soft">None.</p>}
          <ul className="grid gap-1">
            {detail.inbound.map((o) => (
              <li key={`${o.id}${o.expected}`} className="flex justify-between gap-4">
                <span>{fullDay(o.expected)}{o.source === "workspace" && <span className="text-soft"> (approved by you)</span>}</span><span className="num">{count(o.quantity)}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="flex flex-wrap gap-2 border-t border-line pt-5">
        {p.orderQuantity > 0 && <Link to={`/app/reorder?focus=${p.sku}`} className={buttonClass("primary")}>Review the order for {count(p.orderQuantity)}</Link>}
        <Link to={`/app/assistant?ask=${encodeURIComponent(`Why is ${p.sku} marked ${p.status}?`)}`} className={buttonClass()}><MessagesSquare size={16} aria-hidden="true" /> Ask the assistant why</Link>
      </div>
    </div>
  );
}
