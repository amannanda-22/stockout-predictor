/** Live LightGBM inference on the current sales history. */
import { addDays, isClosed } from "../../shared/dates.ts";
import { buildRows, HORIZON, type Series } from "./features.ts";
import { evaluate, type PortableModel } from "./trees.ts";

export interface ForecastPoint {
  date: string;
  horizon: number;
  mean: number;
  low: number;
  high: number;
}

/** Uncalibrated mean, low and high for one feature row. */
export function score(model: PortableModel, row: number[], scale: number): { mean: number; low: number; high: number } {
  const level = 0.5 * row[model.features.indexOf("weekday_mean_8")]! + 0.5 * row[model.features.indexOf("mean_28")]!;
  const base = Math.max(Number.isNaN(level) ? 1 : level, 0.05);
  const mean = Math.exp(evaluate(model.mean, row)) * base * scale;
  return {
    mean,
    low: Math.min(Math.max(evaluate(model.low, row), 0) * scale, mean),
    high: Math.max(Math.max(evaluate(model.high, row), 0) * scale, mean),
  };
}

export function predict(model: PortableModel, series: Series, intervalFactor = 1): ForecastPoint[] {
  const horizons = Array.from({ length: HORIZON }, (_, i) => i + 1);
  const { rows, scale } = buildRows(series, horizons);
  const origin = addDays(series.start, series.units.length - 1);
  return rows.map((row, i) => {
    const date = addDays(origin, i + 1);
    if (isClosed(date)) return { date, horizon: i + 1, mean: 0, low: 0, high: 0 };
    const { mean, low, high } = score(model, row, scale);
    return { date, horizon: i + 1, mean, low: Math.max(mean - intervalFactor * (mean - low), 0), high: mean + intervalFactor * (high - mean) };
  });
}
