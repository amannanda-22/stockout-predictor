import { MODEL_NAMES, type ModelReport } from "../../shared/schemas.ts";
import { decimal, percent } from "../lib/format.ts";
import { useSeen } from "../lib/hooks.ts";

const ABOUT: Record<string, string> = {
  LightGBM: "Gradient-boosted trees over all products at once", Prophet: "Trend and season curve per product", "Weekday average": "Mean of the last eight same weekdays", "Seasonal naive": "Same day last week, repeated",
};

/** Error bars per model, and the plain-language verdict that goes with them. */
export function ModelComparison({ metrics }: { metrics: ModelReport["metrics"] }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const rows = MODEL_NAMES.map((name) => ({ name, wape: metrics.models[name]!.totals["28"]!.wape })).sort((a, b) => a.wape - b.wape);
  const top = Math.max(...rows.map((r) => r.wape));
  const points = (v: number) => decimal(Math.abs(v) * 100);
  const { Prophet: prophet, "Weekday average": weekday, "Seasonal naive": naive } = metrics.comparison;
  return (
    <div ref={ref}>
      <ul className="grid gap-3.5">
        {rows.map((r, i) => (
          <li key={r.name} className="grid items-center gap-x-5 gap-y-1 sm:grid-cols-[17rem_1fr]">
            <span><strong className="font-semibold">{r.name}</strong><span className="block text-sm text-soft">{ABOUT[r.name]}</span></span>
            <span className="flex items-center gap-3">
              <span className="block h-5 origin-left rounded-r-[4px] transition-transform duration-1000 ease-out" style={{ width: `${(r.wape / top) * 82}%`, transform: `scaleX(${seen ? 1 : 0})`, transitionDelay: `${i * 90}ms`, background: r.name === "LightGBM" ? "var(--accent)" : "var(--line-strong)" }} />
              <span className="num">{percent(r.wape, 1)}</span>
            </span>
          </li>
        ))}
      </ul>
      {prophet && weekday && naive && (
        <p className="mt-5 max-w-prose">
          LightGBM beats Prophet by {points(prophet.gap)} points (95% range {points(prophet.high)} to {points(prophet.low)}) and last week's sales by {points(naive.gap)}. Against a simple weekday average the lead is only {points(weekday.gap)} points,{" "}
          {weekday.high > 0 ? <strong>too small to call a win on 28-day totals.</strong> : "a small but consistent win."} Its advantage is on single days: {percent(metrics.models.LightGBM!.daily.wape, 1)} against {percent(metrics.models["Weekday average"]!.daily.wape, 1)}.
        </p>
      )}
    </div>
  );
}
