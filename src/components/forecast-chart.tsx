import { useMemo } from "react";
import type { ForecastPoint, ProductDetail } from "../../shared/schemas.ts";
import { count, decimal, fullDay } from "../lib/format.ts";
import { TimeChart, type Key, type Table } from "./charts.tsx";

export const forecastKeys: Key[] = [
  { label: "Sold", color: "var(--ink)" }, { label: "Forecast", color: "var(--accent)" }, { label: "80% interval", color: "var(--accent)", shape: "area" },
];

export function ForecastChart({ detail, height = 300, past = 60, points = detail.forecast }: { detail: ProductDetail; height?: number; past?: number; points?: ForecastPoint[] }) {
  const { dates, sold, mean, low, high } = useMemo(() => {
    const history = detail.history.slice(-past);
    const gap = points.map(() => null);
    const before = history.map(() => null);
    return {
      dates: [...history.map((h) => h.date), ...points.map((p) => p.date)],
      sold: [...history.map((h) => h.value), ...gap],
      mean: [...before, ...points.map((p) => p.mean)], low: [...before, ...points.map((p) => p.low)], high: [...before, ...points.map((p) => p.high)],
    };
  }, [detail, points, past]);
  return (
    <TimeChart
      dates={dates} today={detail.businessDate} height={height} label={`Daily sales and 28-day forecast for ${detail.product.name}`} format={(v) => (v < 10 && v % 1 ? decimal(v) : count(v))}
      band={{ label: "80% interval", low, high, color: "var(--accent)" }}
      series={[{ key: "sold", label: "sold", color: "var(--ink)", values: sold, width: 1.75 }, { key: "mean", label: "forecast", color: "var(--accent)", values: mean, width: 2.5 }]}
    />
  );
}

export const forecastTable = (detail: ProductDetail, points = detail.forecast): Table => ({
  columns: ["Date", "Sold", "Forecast", "Low", "High"],
  rows: [
    ...points.map((p) => [fullDay(p.date), "", Number(p.mean.toFixed(1)), Number(p.low.toFixed(1)), Number(p.high.toFixed(1))]),
    ...[...detail.history].reverse().map((h) => [fullDay(h.date), h.value, "", "", ""]),
  ],
});
