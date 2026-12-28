/**
 * Reorder mathematics. A port of stockout/inventory.py: see that file for the
 * derivation. tests/unit/parity.test.ts checks both against artifacts/parity.json.
 */
import { gammaQuantile, upperGamma } from "./gamma.ts";

export type Status = "critical" | "reorder" | "watch" | "healthy";

export interface Inbound {
  quantity: number;
  daysUntil: number;
}

export interface Item {
  onHand: number;
  forecast: number[];
  sigmaDay: number;
  gamma: number;
  leadTimeMean: number;
  leadTimeSd: number;
  moq: number;
  packSize: number;
  inbound: Inbound[];
}

export interface Policy {
  serviceLevel: number;
  coverDays: number;
  demandFactor: number;
  leadTimeExtra: number;
}

export interface Decision {
  leadTimeDays: number;
  leadTimeDemand: number;
  leadTimeSigma: number;
  safetyStock: number;
  reorderPoint: number;
  targetLevel: number;
  position: number;
  inboundQuantity: number;
  rawQuantity: number;
  orderQuantity: number;
  daysOfCover: number | null;
  stockoutDay: number | null;
  stockoutProbability: number;
  expectedShortfall: number;
  orderInDays: number | null;
  status: Status;
  overstocked: boolean;
}

export const OVERSTOCK_COVER_DAYS = 90;
export const DEFAULT_POLICY: Policy = { serviceLevel: 0.95, coverDays: 28, demandFactor: 1, leadTimeExtra: 0 };

/** Repeat the final forecast week when a lead time runs past the horizon. */
export function extend(forecast: number[], days: number): number[] {
  const out = forecast.slice(0, days);
  const week = forecast.slice(-7);
  while (out.length < days) out.push(week[(out.length - forecast.length) % 7]!);
  return out;
}

export function demandQuantile(mean: number, sd: number, p: number): number {
  if (mean <= 0) return 0;
  if (sd <= 0) return mean;
  const shape = (mean / sd) ** 2;
  return gammaQuantile(p, shape, mean / shape);
}

/** P(demand > stock). */
export function exceedance(mean: number, sd: number, stock: number): number {
  if (stock <= 0) return mean > 0 ? 1 : 0;
  if (mean <= 0) return 0;
  if (sd <= 0) return mean > stock ? 1 : 0;
  const shape = (mean / sd) ** 2;
  return upperGamma(shape, stock / (mean / shape));
}

/** E[max(demand - stock, 0)]. */
export function shortfall(mean: number, sd: number, stock: number): number {
  if (mean <= 0) return 0;
  if (stock <= 0) return mean - stock;
  if (sd <= 0) return Math.max(mean - stock, 0);
  const shape = (mean / sd) ** 2;
  const x = stock / (mean / shape);
  return Math.max(mean * upperGamma(shape + 1, x) - stock * upperGamma(shape, x), 0);
}

export function roundUpToPack(quantity: number, moq: number, pack: number): number {
  if (quantity <= 0) return 0;
  return Math.ceil(Number((Math.max(quantity, moq) / pack).toFixed(9))) * pack;
}

export function decide(item: Item, policy: Policy = DEFAULT_POLICY): Decision {
  const lead = Math.max(1, Math.ceil(item.leadTimeMean + policy.leadTimeExtra));
  const span = Math.max(lead + policy.coverDays, 120);
  const daily = extend(item.forecast, span).map((v) => Math.max(v, 0) * policy.demandFactor);
  const cumulative = [0];
  for (const value of daily) cumulative.push(cumulative.at(-1)! + value);
  const sigmaDay = item.sigmaDay * policy.demandFactor;
  const spread = (days: number) => sigmaDay * days ** item.gamma;

  const mu = cumulative[lead]!;
  const rate = mu / lead;
  const sd = Math.hypot(spread(lead), rate * item.leadTimeSd);
  const safety = Math.max(demandQuantile(mu, sd, policy.serviceLevel) - mu, 0);
  const reorderPoint = mu + safety;
  const target = cumulative[lead + policy.coverDays]! + safety;

  const inbound = item.inbound.filter((i) => i.quantity > 0);
  const incoming = inbound.reduce((sum, i) => sum + i.quantity, 0);
  const position = item.onHand + incoming;
  const raw = position <= reorderPoint ? target - position : 0;
  const quantity = roundUpToPack(raw, item.moq, item.packSize);

  // Walk the expected path, adding deliveries on the morning they arrive.
  const supply = (day: number) => inbound.reduce((sum, i) => sum + (i.daysUntil <= day ? i.quantity : 0), item.onHand);
  let stockoutDay: number | null = null;
  for (let day = 1; day <= span; day++) {
    if (daily[day - 1]! > 0 && supply(day) < cumulative[day]!) {
      stockoutDay = day;
      break;
    }
  }
  const average = cumulative[28]! / 28;
  const cover = average > 0 ? item.onHand / average : null;

  // Risk peaks just before each delivery, so only those moments need checking.
  const moments = new Set([lead, ...inbound.filter((i) => i.daysUntil > 1 && i.daysUntil <= lead).map((i) => i.daysUntil - 1)]);
  let risk = 0;
  let lost = 0;
  for (const day of moments) {
    const extra = day === lead ? rate * item.leadTimeSd : 0;
    const daySd = Math.hypot(spread(day), extra);
    risk = Math.max(risk, exceedance(cumulative[day]!, daySd, supply(day)));
    lost = Math.max(lost, shortfall(cumulative[day]!, daySd, supply(day)));
  }

  let orderIn: number | null = null;
  for (let day = 0; day <= span; day++) {
    if (position - cumulative[day]! <= reorderPoint) {
      orderIn = day;
      break;
    }
  }

  const status: Status =
    risk >= 0.5
      ? "critical"
      : quantity > 0
        ? "reorder"
        : risk >= 1 - policy.serviceLevel || (orderIn !== null && orderIn <= 7)
          ? "watch"
          : "healthy";
  return {
    leadTimeDays: lead,
    leadTimeDemand: mu,
    leadTimeSigma: sd,
    safetyStock: safety,
    reorderPoint,
    targetLevel: target,
    position,
    inboundQuantity: incoming,
    rawQuantity: raw,
    orderQuantity: quantity,
    daysOfCover: cover,
    stockoutDay,
    stockoutProbability: risk,
    expectedShortfall: lost,
    orderInDays: orderIn,
    status,
    overstocked: cover !== null && cover > OVERSTOCK_COVER_DAYS,
  };
}
