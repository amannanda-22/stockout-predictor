/**
 * Forecast features. A port of rows_for_origin in stockout/features.py, for one
 * product at a time. The parity test compares every value.
 */
import { addDays, BANK_HOLIDAYS, weekday } from "../../shared/dates.ts";

export const HORIZON = 28;
const EWM_WINDOW = 112;

export interface Series {
  /** First calendar day of the arrays below. */
  start: string;
  /** Units per day; NaN before the product's first sale, 0 on days without sales. */
  units: number[];
  /** Last known price per day, carried forward. */
  price: number[];
  /** Catalogue total per day. */
  market: number[];
  categoryCode: number;
}

const at = (values: number[], index: number) => (index >= 0 && index < values.length ? values[index]! : NaN);

function known(values: number[], start: number, stop: number): number[] {
  const out: number[] = [];
  for (let i = start; i < stop; i++) {
    const v = at(values, i);
    if (!Number.isNaN(v)) out.push(v);
  }
  return out;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const average = (values: number[], minimum = 3) => (values.length >= minimum && values.length ? sum(values) / values.length : NaN);

function deviation(values: number[]): number {
  const mean = average(values);
  return Number.isNaN(mean) ? NaN : Math.sqrt(sum(values.map((v) => (v - mean) ** 2)) / values.length);
}

function ewm(values: number[], span: number): number {
  const alpha = 2 / (span + 1);
  let state = NaN;
  for (const value of values) state = Number.isNaN(state) ? value : alpha * value + (1 - alpha) * state;
  return state;
}

export function buildRows(series: Series, horizons: number[]): { rows: number[][]; scale: number } {
  const { units, price, market } = series;
  const t = units.length - 1;
  const recent = average(known(units, t - 55, t + 1));
  const scale = Math.max(Number.isNaN(recent) ? 1 : recent, 0.5);
  const lag = (k: number) => at(units, t - k + 1) / scale;
  const last7 = known(units, t - 6, t + 1);
  const last28 = known(units, t - 27, t + 1);
  const history = known(units, t - EWM_WINDOW + 1, t + 1);
  const ratio = at(price, t) / average(known(price, t - 89, t + 1), 1);
  const lastYearBase = average(known(units, t - 391, t - 363), 14);
  const marketMean = (from: number, to: number) => (from >= 0 ? sum(market.slice(from, to)) / (to - from) : NaN);
  const marketBase = marketMean(t - 391, t - 363);

  const atOrigin = [
    lag(1), lag(7), lag(14), lag(28), lag(56),
    average(last7) / scale,
    average(last28) / scale,
    recent / scale,
    deviation(last7) / scale,
    deviation(last28) / scale,
    ewm(history, 7) / scale,
    ewm(history, 28) / scale,
    last28.length >= 3 ? last28.filter((v) => v === 0).length / last28.length : NaN,
  ];
  const fixed = [ratio, Number.isNaN(ratio) ? NaN : Number(ratio < 0.9), Math.log(scale), series.categoryCode];
  const origin = addDays(series.start, t);

  const rows = horizons.map((h) => {
    const ahead = t + h;
    const target = addDays(origin, h);
    const day = weekday(target);
    const weeksBack = Math.floor((h + 6) / 7);
    const sameWeekday = Array.from({ length: 8 }, (_, k) => at(units, ahead - 7 * (weeksBack + k)));
    const clean = (values: number[]) => values.filter((v) => !Number.isNaN(v));
    const yearNear = average(known(units, ahead - 378, ahead - 349), 14);
    return [
      h, day, Number(day >= 5), Number(BANK_HOLIDAYS.has(addDays(target, -1))),
      ...atOrigin,
      sameWeekday[0]! / scale,
      average(clean(sameWeekday.slice(0, 4)), 1) / scale,
      average(clean(sameWeekday), 1) / scale,
      average(known(units, ahead - 367, ahead - 360)) / scale,
      lastYearBase > 0 ? Math.min(yearNear / lastYearBase, 10) : NaN,
      marketBase ? marketMean(ahead - 378, ahead - 349) / marketBase : NaN,
      ...fixed,
    ];
  });
  return { rows, scale };
}
