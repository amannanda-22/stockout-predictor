import { Cpu } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import type { z } from "zod";
import { sortProducts } from "../../shared/products.ts";
import { insightsSchema, liveForecast, productDetail, productList, type Insights, type ProductDetail } from "../../shared/schemas.ts";
import { ALL_PRODUCTS } from "../app-shell.tsx";
import { ChartPanel, Columns, DataTable, TimeChart, type Series } from "../components/charts.tsx";
import { ForecastChart, forecastKeys, forecastTable } from "../components/forecast-chart.tsx";
import { Button, Figure, Loaded, PageHeader, Panel, Segmented, Select, Skeleton, toast } from "../components/ui.tsx";
import { request, useResource } from "../lib/api.ts";
import { count, day, decimal, fullDay, month, percent } from "../lib/format.ts";
import { useTitle } from "../lib/hooks.ts";

export default function ForecastPage() {
  useTitle("Demand Forecast");
  const [params, setParams] = useSearchParams();
  const products = useResource(ALL_PRODUCTS, productList);
  const insights = useResource("/insights", insightsSchema);
  const rows = products.data ? sortProducts(products.data.items, "salesValue", "desc") : [];
  const sku = params.get("sku") ?? rows[0]?.sku ?? null;
  const detail = useResource(sku ? `/products/${sku}` : null, productDetail);
  const known = rows.some((r) => r.sku === sku);
  return (
    <>
      <PageHeader title="Demand Forecast">Daily demand for the next 28 days, with the range each day should fall in eight times out of ten.</PageHeader>
      <div className="grid gap-5">
        <div>
          <Select
            aria-label="Product" className="w-full max-w-md" value={sku ?? ""} onChange={(e) => setParams({ sku: e.target.value }, { replace: true, preventScrollReset: true })}
            options={[...(known ? [] : [[sku ?? "", sku ?? "Loading products"] as [string, string]]), ...rows.map((r): [string, string] => [r.sku, `${r.name} (${r.sku})`])]}
          />
        </div>
        <Loaded resource={detail} skeleton={<Skeleton className="h-[30rem]" />}>{(data) => <Product key={data.product.sku} detail={data} />}</Loaded>
        <h2 className="mt-6 text-xl">Patterns in the sales data</h2>
        <Loaded resource={insights}>{(data) => <Patterns data={data} />}</Loaded>
      </div>
    </>
  );
}

const MODELS: { key: "lightgbm" | "prophet" | "weekdayAverage" | "seasonalNaive"; label: string; color: string }[] = [
  { key: "lightgbm", label: "LightGBM", color: "var(--series-1)" },
  { key: "prophet", label: "Prophet", color: "var(--series-2)" },
  { key: "weekdayAverage", label: "Weekday average", color: "var(--series-3)" },
  { key: "seasonalNaive", label: "Same day last week", color: "var(--series-4)" },
];

function Product({ detail }: { detail: ProductDetail }) {
  const [past, setPast] = useState<"28" | "60" | "120">("60");
  const [live, setLive] = useState<z.infer<typeof liveForecast>>();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<string[]>(["lightgbm", "prophet"]);
  const { product: p, profile, backtest } = detail;
  const run = async () => {
    setBusy(true);
    try {
      setLive(await request("POST", `/forecasts/${p.sku}/run`, liveForecast));
    } catch (error) {
      toast((error as Error).message, true);
    }
    setBusy(false);
  };
  const sold = detail.history.slice(-28).reduce((sum, h) => sum + h.value, 0);
  const points = live?.points ?? detail.forecast;
  const actual = backtest.reduce((sum, b) => sum + b.actual, 0);
  return (
    <>
      <ChartPanel
        title={p.name} keys={forecastKeys} table={forecastTable(detail, points)}
        note={live
          ? `Calculated just now by ${live.modelVersion}: ${count(live.trees)} decision trees in ${decimal(live.milliseconds)} ms. Trained on sales up to ${fullDay(live.trainedThrough)}.`
          : `${profile.model}. ${profile.reason}.`}
        actions={
          <>
            <Segmented label="History shown" value={past} onChange={setPast} options={[["28", "4 weeks"], ["60", "2 months"], ["120", "4 months"]]} />
            {profile.model === "LightGBM" && <Button size="sm" busy={busy} onClick={run}><Cpu size={15} aria-hidden="true" /> {busy ? "Running" : "Run the model now"}</Button>}
          </>
        }
      >
        <ForecastChart detail={detail} points={points} past={Number(past)} height={320} />
        <dl className="mt-5 grid grid-cols-2 gap-6 border-t border-line pt-5 sm:grid-cols-4">
          <Figure label="Next 28 days" value={count(points.reduce((sum, x) => sum + x.mean, 0))} note={`${count(sold)} sold in the last 28`} />
          <Figure label="Next 7 days" value={count(points.slice(0, 7).reduce((sum, x) => sum + x.mean, 0))} />
          <Figure label="Demand class" value={p.xyz} note={p.cv === null ? "Too little history" : `Weekly variation ${percent(p.cv)}`} />
          <Figure label="Past error, 28-day total" value={profile.backtestWape === null ? "None" : percent(profile.backtestWape)} note="Average over the walk-forward tests" />
        </dl>
      </ChartPanel>

      {backtest.length > 0 && (
        <ChartPanel
          title="How the models did on days they had not seen" note={`Forecasts made on ${day(backtest[0]!.date)} for the next four weeks, against what sold.`}
          keys={[{ label: "Sold", color: "var(--ink)" }, ...MODELS.filter((m) => shown.includes(m.key))]}
          table={{ columns: ["Date", "Sold", ...MODELS.map((m) => m.label)], rows: backtest.map((b) => [fullDay(b.date), b.actual, ...MODELS.map((m) => b[m.key])]) }}
        >
          <TimeChart
            dates={backtest.map((b) => b.date)} height={260} label={`Backtest for ${p.name}`}
            series={[
              { key: "actual", label: "sold", color: "var(--ink)", values: backtest.map((b) => b.actual), width: 1.75 },
              ...MODELS.filter((m) => shown.includes(m.key)).map((m): Series => ({ ...m, values: backtest.map((b) => b[m.key]) })),
            ]}
          />
          <fieldset className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-4 text-sm">
            <legend className="sr-only">Models shown</legend>
            {MODELS.map((m) => {
              const total = backtest.reduce((sum, b) => sum + b[m.key], 0);
              return (
                <label key={m.key} className="flex items-center gap-2">
                  <input type="checkbox" checked={shown.includes(m.key)} onChange={(e) => setShown(e.target.checked ? [...shown, m.key] : shown.filter((k) => k !== m.key))} />
                  {m.label} <span className="text-soft">{count(total)} forecast, {count(actual)} sold</span>
                </label>
              );
            })}
          </fieldset>
        </ChartPanel>
      )}
    </>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Patterns({ data }: { data: Insights }) {
  const { seasonality, decomposition: parts, distribution, outliers } = data;
  const [category, setCategory] = useState("Christmas");
  const weekly = seasonality.category_weekly[category] ?? Object.values(seasonality.category_weekly)[0]!;
  const months = seasonality.month.map((m) => ({ key: `${m.year}-${m.month}`, label: month(`${m.year}-${String(m.month).padStart(2, "0")}-01`), value: m.units_per_open_day }));
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <ChartPanel title="By month" note="Units per open day. The run-up to Christmas dominates the year." table={{ columns: ["Month", "Units per open day"], rows: months.map((m) => [m.label, Math.round(m.value)]) }}>
        <Columns label="Units per open day by month" items={months} height={230} every={4} />
      </ChartPanel>
      <ChartPanel title="By weekday" note="Compared with an average open day. The shop closes on Saturdays." table={{ columns: ["Weekday", "Index"], rows: seasonality.weekday.map((w) => [WEEKDAYS[w.day]!, w.index]) }}>
        <Columns label="Demand index by weekday" items={seasonality.weekday.map((w) => ({ key: String(w.day), label: WEEKDAYS[w.day]!, value: w.index }))} format={(v) => decimal(v, 1)} height={230} reference={{ label: "Average", value: 1 }} />
      </ChartPanel>
      <ChartPanel
        title="By category" note="Units per week over the last year." table={{ columns: ["Week of", "Units"], rows: weekly.map((w) => [fullDay(w.week), w.units]) }}
        actions={<Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} options={Object.keys(seasonality.category_weekly).map((c) => [c, c])} />}
      >
        <TimeChart dates={weekly.map((w) => w.week)} height={230} label={`Weekly units for ${category}`} titleFor={(d) => `Week of ${day(d)}`} series={[{ key: "units", label: "units", color: "var(--mint)", values: weekly.map((w) => w.units), fill: true }]} />
      </ChartPanel>
      <ChartPanel
        title="Trend and season" note={`Total demand split into parts, on a log scale. Trend strength ${percent(parts.trend_strength)}, weekly season ${percent(parts.seasonal_strength)}.`}
        keys={[{ label: "Observed", color: "var(--soft)" }, { label: "Trend", color: "var(--accent)" }]}
        table={{ columns: ["Date", "Observed", "Trend", "Season", "Remainder"], rows: parts.points.map((x) => [fullDay(x.date), ...[x.observed, x.trend, x.seasonal, x.residual].map((v) => Number(v.toFixed(3)))]) }}
      >
        <TimeChart
          dates={parts.points.map((x) => x.date)} height={230} label="Observed demand and trend" zero={false} format={(v) => decimal(v)}
          series={[{ key: "observed", label: "observed", color: "var(--soft)", values: parts.points.map((x) => x.observed), width: 1 }, { key: "trend", label: "trend", color: "var(--accent)", values: parts.points.map((x) => x.trend), width: 2.5 }]}
        />
      </ChartPanel>
      <ChartPanel
        title="How many units sell on a day" note={`${percent(distribution.zero_share)} of product-days have no sale at all, and the rest are skewed. This is why the model uses a Tweedie loss.`}
        table={{ columns: ["Units", "Share of product-days"], rows: distribution.bins.map((b) => [b.label, percent(b.share, 1)]) }}
      >
        <Columns label="Share of product-days by units sold" items={distribution.bins.map((b) => ({ key: b.label, label: b.label, tick: b.label.replace(/-.*/, "+"), value: b.share }))} format={(v) => percent(v)} height={230} />
      </ChartPanel>
      <Panel title="Unusual days" note={`${outliers.found} of ${count(outliers.tested_days)} product-days sit far outside their usual range. They are kept in the data and shown here for review.`}>
        <DataTable caption="Largest outliers" columns={["Product", "Date", "Sold", "Typical"]} rows={outliers.largest.map((o) => [o.name, fullDay(o.date), o.units, o.typical])} />
      </Panel>
    </div>
  );
}
