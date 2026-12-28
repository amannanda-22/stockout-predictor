import { useNavigate } from "react-router";
import { addDays, daysBetween } from "../../shared/dates.ts";
import { overviewSchema, productList, type Overview, type ProductRow } from "../../shared/schemas.ts";
import { ALL_PRODUCTS } from "../app-shell.tsx";
import { BarList, ChartPanel, ShareBar, TimeChart } from "../components/charts.tsx";
import { Skyline } from "../components/skyline.tsx";
import { Figure, Loaded, Panel, Skeleton, STATUS, StatusTag, STATUSES } from "../components/ui.tsx";
import { useResource } from "../lib/api.ts";
import { chance, count, day, fullDay, money, percent, plural } from "../lib/format.ts";
import { useProductDrawer, useTitle } from "../lib/hooks.ts";

export default function OverviewPage() {
  useTitle("Overview");
  const overview = useResource("/overview", overviewSchema);
  return <Loaded resource={overview} skeleton={<div className="grid gap-5"><Skeleton className="h-28" /><Skeleton className="h-72" /><Skeleton className="h-72" /></div>}>{(data) => <Content data={data} />}</Loaded>;
}

function Content({ data }: { data: Overview }) {
  const products = useResource(ALL_PRODUCTS, productList);
  const { open } = useProductDrawer();
  const navigate = useNavigate();
  const goTo = (status: string) => void navigate(`/app/inventory?status=${status}`);
  return (
    <div className="grid gap-5">
      <header className="max-w-4xl">
        <h1 className="text-[1.75rem] leading-tight sm:text-[2.3rem]">
          {data.toReorder ? `${plural(data.toReorder, "product")} should be ordered today.` : "Nothing needs an order today."}
        </h1>
        <p className="mt-2 text-[1.05rem] text-soft">
          {data.exposure > 0 && <>About <strong className="text-ink">{money(data.exposure)}</strong> of sales is likely to be lost before new stock can arrive. </>}
          {data.pending > 0 && `${plural(data.pending, "recommendation")} still ${data.pending === 1 ? "needs" : "need"} your decision.`}
        </p>
      </header>

      <dl className="grid grid-cols-2 gap-x-8 gap-y-5 border-y border-line py-5 sm:grid-cols-4 xl:grid-cols-7">
        <Figure label="Active products" value={count(data.products)} />
        <Figure label="Units in stock" value={count(data.units)} note={`${money(data.stockValue)} at selling price`} />
        <Figure label="At risk" value={count(data.atRisk)} note="Not marked healthy" />
        <Figure label="To reorder" value={count(data.toReorder)} />
        <Figure label="Overstocked" value={count(data.overstocked)} note="Over 90 days of cover" />
        <Figure label="Pending decisions" value={count(data.pending)} />
        <Figure
          label="Forecast accuracy" value={percent(data.accuracy.backtest)}
          note={data.accuracy.live === null ? "28-day totals, backtest" : `Backtest, 28-day totals. Last ${data.accuracy.liveDays} days live: ${percent(data.accuracy.live)}`}
        />
      </dl>

      <Panel title="Every product against its reorder point" note="Stock on hand plus stock on order. Any column below the line needs an order. Select one to see why.">
        <Loaded resource={products} skeleton={<Skeleton className="h-64" />}>{(list) => <Skyline rows={list.items} onSelect={open} />}</Loaded>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-[1.15fr_1fr]">
        <Panel title="Order these first" note="Highest chance of running out before a new order can arrive.">
          <ul className="-mx-2">
            {data.urgent.map((r) => (
              <li key={r.sku}>
                <button type="button" onClick={() => open(r.sku)} className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 rounded-lg px-2 py-2.5 text-left hover:bg-raised sm:grid-cols-[1fr_6.5rem_8.5rem]">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.name}</span>
                    <span className="text-sm text-soft">{count(r.onHand)} in stock{r.incoming > 0 && `, ${count(r.incoming)} on order`}, {chance(r.stockoutProbability)} risk</span>
                  </span>
                  <span className="hidden sm:block"><StatusTag status={r.status} /></span>
                  <span className="text-right">{r.orderQuantity ? <><span className="num block font-medium">{count(r.orderQuantity)}</span><span className="text-[0.8125rem] text-soft">to order</span></> : <span className="text-sm text-soft">Chase delivery</span>}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
        <Upcoming rows={data.upcoming} today={data.businessDate} onSelect={open} />
      </div>

      <ChartPanel
        title="Demand across all products" note={`Units sold per day, with the forecast made ${data.accuracy.liveDays ? `on ${day(addDays(data.businessDate, -data.accuracy.liveDays))} and today's` : "today"} for the next 28 days. The shop is closed on Saturdays.`}
        keys={[{ label: "Sold", color: "var(--ink)" }, { label: "Forecast", color: "var(--accent)" }]}
        table={{ columns: ["Date", "Sold", "Forecast"], rows: data.trend.map((t) => [fullDay(t.date), t.actual ?? "", t.forecast === null ? "" : Math.round(t.forecast)]) }}
      >
        <TimeChart
          dates={data.trend.map((t) => t.date)} today={data.businessDate} height={270} label="Units sold per day and forecast" format={(v) => count(v)}
          series={[
            { key: "actual", label: "sold", color: "var(--ink)", values: data.trend.map((t) => t.actual), width: 1.75 },
            { key: "forecast", label: "forecast", color: "var(--accent)", values: data.trend.map((t) => t.forecast), width: 2.5 },
          ]}
        />
      </ChartPanel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Inventory health">
          <ShareBar
            label="Products by status" onSelect={goTo}
            parts={STATUSES.map((s) => {
              const { label, color, icon: Icon } = STATUS[s];
              return { key: s, label, value: data.health[s] ?? 0, color, icon: <Icon size={16} style={{ color }} aria-hidden="true" /> };
            })}
          />
          <ul className="mt-5 grid gap-1.5 border-t border-line pt-4 text-sm">{STATUSES.map((s) => <li key={s} className="flex gap-3"><span className="w-24 shrink-0"><StatusTag status={s} /></span><span className="text-soft">{STATUS[s].meaning}</span></li>)}</ul>
        </Panel>
        <Panel title="Where the stock is" note="Stock value at selling price. The source data has no purchase cost.">
          <BarList
            label="Stock value by category" format={money} items={data.valueByCategory.map((c) => ({ key: c.category, label: c.category, value: c.value, detail: [{ label: "Units", value: count(c.units) }] }))}
            onSelect={(category) => void navigate(`/app/inventory?category=${encodeURIComponent(category)}`)}
          />
        </Panel>
      </div>
    </div>
  );
}

/** The next four weeks as a strip: each dot is a product on its expected stock-out date. */
function Upcoming({ rows, today, onSelect }: { rows: ProductRow[]; today: string; onSelect: (sku: string) => void }) {
  return (
    <Panel title="Expected stock-outs, next 28 days" note="If nothing new is ordered and demand follows the forecast.">
      {rows.length === 0 && <p className="text-soft">No product is expected to run out.</p>}
      <ul className="grid gap-1">
        {rows.map((r) => {
          const left = daysBetween(today, r.stockoutDate!);
          return (
            <li key={r.sku}>
              <button type="button" onClick={() => onSelect(r.sku)} aria-label={`${r.name}, ${fullDay(r.stockoutDate!)}`} className="group grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3.6rem] items-center gap-3 rounded-md px-1 py-1.5 text-left text-sm hover:bg-raised">
                <span className="truncate">{r.name}</span>
                <span className="relative h-3" aria-hidden="true">
                  <span className="absolute top-1/2 right-0 left-0 h-px bg-line" />
                  <span className="absolute top-1/2 left-0 h-0.5 -translate-y-1/2 rounded" style={{ width: `${(left / 28) * 100}%`, background: STATUS[r.status].color }} />
                  <span className="absolute top-1/2 size-2.5 -translate-1/2 rounded-full" style={{ left: `${(left / 28) * 100}%`, background: STATUS[r.status].color }} />
                </span>
                <span className="num text-right text-soft">{day(r.stockoutDate!)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
