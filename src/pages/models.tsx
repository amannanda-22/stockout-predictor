import { MODEL_NAMES, modelReport, type ModelReport } from "../../shared/schemas.ts";
import { BarList, ChartPanel, Columns, TimeChart } from "../components/charts.tsx";
import { ModelComparison } from "../components/model-comparison.tsx";
import { Figure, Loaded, PageHeader, Panel, Segmented, Skeleton } from "../components/ui.tsx";
import { useResource } from "../lib/api.ts";
import { count, day, decimal, fullDay, percent } from "../lib/format.ts";
import { useTitle } from "../lib/hooks.ts";
import { useState } from "react";

const COLOR: Record<string, string> = { LightGBM: "var(--series-1)", Prophet: "var(--series-2)", "Weekday average": "var(--series-3)", "Seasonal naive": "var(--series-4)" };
const FEATURES: Record<string, string> = {
  horizon: "Days ahead", day_of_week: "Weekday", is_weekend: "Weekend", after_holiday: "Day after a holiday", mean_7: "Average, last 7 days", mean_28: "Average, last 28 days", mean_56: "Average, last 56 days",
  std_7: "Spread, last 7 days", std_28: "Spread, last 28 days", ewm_7: "Smoothed recent demand, fast", ewm_28: "Smoothed recent demand, slow", zero_share_28: "Share of days without a sale",
  weekday_last: "Same weekday last week", weekday_mean_4: "This weekday, 4-week mean", weekday_mean_8: "This weekday, 8-week mean", last_year_level: "Same week last year",
  last_year_lift: "Seasonal lift last year", market_year_lift: "Shop-wide seasonal lift", price_ratio: "Price against its usual level", price_drop: "On discount", log_scale: "Size of the product", category: "Category",
  lag_1: "Sales today", lag_7: "Sales 7 days ago", lag_14: "Sales 14 days ago", lag_28: "Sales 28 days ago", lag_56: "Sales 56 days ago",
};

export default function ModelsPage() {
  useTitle("Model Intelligence");
  const report = useResource("/models", modelReport);
  return (
    <>
      <PageHeader title="Model Intelligence">Which forecast wins, by how much, and how far to trust it. All results come from days the models had not seen.</PageHeader>
      <Loaded resource={report} skeleton={<Skeleton className="h-[40rem]" />}>{(data) => <Report data={data} />}</Loaded>
    </>
  );
}

function Report({ data }: { data: ModelReport }) {
  const { metrics: m, current, live } = data;
  const [horizon, setHorizon] = useState<"7" | "14" | "28">("28");
  const best = m.models.LightGBM!;
  const interval = m.interval;
  const service = m.service.filter((s) => s.target === 0.95);
  const scores = MODEL_NAMES.map((name) => ({ name, ...m.models[name]! }));
  return (
    <div className="grid gap-5">
      <dl className="grid grid-cols-2 gap-x-8 gap-y-5 border-y border-line py-5 lg:grid-cols-4">
        <Figure label="Error on 28-day totals" value={percent(best.totals["28"]!.wape, 1)} note="LightGBM, weighted absolute error (WAPE)" />
        <Figure label="Inside the 80% interval" value={percent(interval.calibrated, 1)} note="Of unseen days. The target is 80%" />
        <Figure label={live.days ? `Live error, last ${live.days} days` : "Live error"} value={live.wape === null ? "None yet" : percent(live.wape, 1)} note={live.since ? `Forecast of ${day(live.since)} against sales since` : "Needs a second pipeline run"} />
        <Figure label="Current model" value={<span className="num text-xl">{current.id}</span>} note={`Trained on ${count(current.trainingRows)} rows, sales to ${fullDay(current.trainedThrough)}`} />
      </dl>

      <Panel title="Four ways to forecast the same demand" note={`${m.folds} walk-forward tests between ${fullDay(m.first_origin)} and ${fullDay(m.last_origin)}. Each time, the models saw only the past and forecast the next ${m.horizon} days for ${m.products} products. Shorter is better.`}>
        <ModelComparison metrics={m} />
      </Panel>

      <ChartPanel
        title="Error in each test" note="Weighted absolute error on 28-day totals per starting date." keys={MODEL_NAMES.map((name) => ({ label: name, color: COLOR[name]! }))}
        table={{ columns: ["Starting", ...MODEL_NAMES], rows: best.folds.map((f, i) => [fullDay(f.origin), ...scores.map((s) => percent(s.folds[i]!.wape, 1))]) }}
      >
        <TimeChart dates={best.folds.map((f) => f.origin)} height={250} label="Error by test" format={(v) => percent(v)} titleFor={(d) => `Starting ${fullDay(d)}`} series={scores.map((s) => ({ key: s.name, label: s.name, color: COLOR[s.name]!, values: s.folds.map((f) => f.wape) }))} />
      </ChartPanel>

      <Panel title="All scores" actions={<Segmented label="Forecast total over" value={horizon} onChange={setHorizon} options={[["7", "7 days"], ["14", "14 days"], ["28", "28 days"]]} />}>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="All scores">
          <table className="w-full min-w-[44rem] text-sm">
            <thead>
              <tr className="border-b border-line text-right text-soft">
                <th scope="col" className="py-2 text-left font-medium">Model</th>
                {[`WAPE, ${horizon}-day total`, "WAPE, daily", "MAE, daily", "RMSE, daily", "sMAPE, daily", "Bias, daily"].map((h) => <th key={h} scope="col" className="px-3 font-medium whitespace-nowrap last:pr-0">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {scores.map((s) => (
                <tr key={s.name} className={`border-b border-line text-right last:border-0 ${s.name === "LightGBM" ? "font-semibold" : ""}`}>
                  <th scope="row" className="py-2.5 text-left font-[inherit]"><span className="mr-2 inline-block size-2.5 rounded-sm" style={{ background: COLOR[s.name] }} />{s.name}</th>
                  {[percent(s.totals[horizon]!.wape, 1), percent(s.daily.wape, 1), decimal(s.daily.mae), decimal(s.daily.rmse), percent(s.daily.smape), `${s.daily.bias > 0 ? "+" : ""}${percent(s.daily.bias, 1)}`].map((v, i) => <td key={i} className="num px-3 last:pr-0">{v}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm text-soft">WAPE is the total error divided by total sales. Daily errors are large because single products sell in bursts. Orders depend on totals over weeks, where bursts even out. sMAPE is shown for reference: it breaks down when a day sells nothing.</p>
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Is the uncertainty honest?" note="Safety stock depends on this more than on the forecast itself.">
          <p>The 80% interval held <strong>{percent(interval.raw, 1)}</strong> of unseen days as trained and <strong>{percent(interval.calibrated, 1)}</strong> after calibration, tested on one period at a time with the others used to calibrate.</p>
          <table className="mt-4 w-full text-sm">
            <caption className="mb-2 text-left text-soft">Stock set for a 95% chance of not running out. How often was it really enough?</caption>
            <thead><tr className="border-b border-line text-soft"><th scope="col" className="py-2 text-left font-medium">Period</th><th scope="col" className="text-right font-medium">Gamma (used)</th><th scope="col" className="text-right font-medium">Normal (textbook)</th></tr></thead>
            <tbody>
              {[...new Set(service.map((s) => s.days))].map((d) => {
                const get = (family: string) => service.find((s) => s.days === d && s.family === family);
                return <tr key={d} className="border-b border-line last:border-0"><td className="py-2">{d} days</td>{["gamma", "normal"].map((f) => <td key={f} className="num text-right">{get(f) ? percent(get(f)!.achieved, 1) : "–"}</td>)}</tr>;
              })}
            </tbody>
          </table>
          <p className="mt-3 text-sm text-soft">Demand is skewed, so a Gamma distribution describes it better than the usual bell curve.</p>
        </Panel>
        <ChartPanel title="Error by days ahead" note="LightGBM, single days. Gaps are Saturdays, when the shop is closed." table={{ columns: ["Days ahead", "WAPE"], rows: m.wape_by_horizon.map((v, i) => [i + 1, v === null ? "Closed" : percent(v, 1)]) }}>
          <Columns label="Daily error by days ahead" items={m.wape_by_horizon.map((v, i) => ({ key: String(i + 1), label: String(i + 1), value: v ?? 0 }))} format={(v) => percent(v)} height={250} every={3} color="var(--series-1)" />
        </ChartPanel>
        <Panel title="What the model looks at" note="Share of the total improvement each input brings.">
          <BarList label="Feature importance" format={(v) => percent(v, 1)} color="var(--series-1)" items={m.importance.slice(0, 10).map((f) => ({ key: f.feature, label: FEATURES[f.feature] ?? f.feature.replaceAll("_", " "), value: f.share }))} />
        </Panel>
        <ChartPanel title="Where the forecast misses" note="Actual minus forecast, in units of each product's usual error. The long right tail is demand bursts nobody could see coming." table={{ columns: ["From", "To", "Share"], rows: m.residuals.bins.map((b) => [b.from, b.to, percent(b.share, 1)]) }}>
          <Columns label="Distribution of errors" items={m.residuals.bins.map((b) => ({ key: String(b.from), label: String(b.from), value: b.share }))} format={(v) => percent(v)} height={250} every={4} color="var(--series-1)" />
        </ChartPanel>
        <ChartPanel title="By category" note="LightGBM error on 28-day totals. Seasonal ranges are harder." table={{ columns: ["Category", "Products", ...MODEL_NAMES], rows: m.by_category.map((c) => [c.category, c.products, ...MODEL_NAMES.map((n) => percent(c[n] as number, 1))]) }}>
          <BarList label="Error by category" format={(v) => percent(v)} color="var(--series-1)" items={[...m.by_category].sort((a, b) => (a.LightGBM as number) - (b.LightGBM as number)).map((c) => ({ key: c.category, label: c.category, value: c.LightGBM as number }))} />
        </ChartPanel>
        <Panel title="Which model makes each forecast" note={`${m.prophet_fallbacks} of the test series were too short for Prophet, so its score uses the weekday average there.`}>
          <ul className="grid gap-3">{data.mix.map((x) => <li key={x.model}><strong>{x.products} products: {x.model}</strong><p className="text-sm text-soft">{x.reason}</p></li>)}</ul>
          {m.ablation && (
            <>
              <h3 className="mt-6 text-base">Inputs that were tried and dropped</h3>
              <p className="mt-1 text-sm text-soft">Month, week of year, price level and product age made results worse: {Object.entries(m.ablation.results).map(([name, r]) => `${percent(r["28"]!, 1)} error ${name === "Selected features" ? "without them" : "with them"}`).join(", ")}. With under two years of history the model memorised dates instead of learning seasons.</p>
            </>
          )}
          <h3 className="mt-6 text-base">Versions</h3>
          <ul className="mt-1 text-sm">{data.versions.map((v) => <li key={v.id} className="flex justify-between gap-4 py-1"><span className="num">{v.id}</span><span className="text-soft">{count(v.trainingRows)} rows</span></li>)}</ul>
        </Panel>
      </div>
    </div>
  );
}
