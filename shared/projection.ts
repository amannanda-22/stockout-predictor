/** Expected stock, day by day, if demand follows the forecast. Used for the reorder timeline. */
import { decide, extend, roundUpToPack, type Item, type Policy } from "./inventory.ts";

export interface ProjectedDay {
  day: number;
  /** Stock in the morning after deliveries, and in the evening after sales. */
  open: number;
  close: number;
  received: number;
  missed: number;
}
export interface PlannedOrder {
  day: number;
  quantity: number;
  arrives: number;
}

export function project(item: Item, days: number, order?: PlannedOrder, demandFactor = 1): ProjectedDay[] {
  const demand = extend(item.forecast, days).map((v) => Math.max(v, 0) * demandFactor);
  let stock = item.onHand;
  return demand.map((wanted, i) => {
    const day = i + 1;
    const received =
      item.inbound.reduce((sum, o) => sum + (o.daysUntil === day ? o.quantity : 0), 0) + (order?.arrives === day ? order.quantity : 0);
    const open = stock + received;
    const sold = Math.min(open, wanted);
    stock = open - sold;
    return { day, open, close: stock, received, missed: wanted - sold };
  });
}

/** The first day stock on hand plus on order is expected to fall to the reorder point. 0 means today. */
export function reorderDay(item: Item, policy: Policy, days = 60): number {
  const { reorderPoint, position } = decide(item, policy);
  if (position <= reorderPoint) return 0;
  const demand = extend(item.forecast, days);
  let left = position;
  for (let day = 1; day <= days; day++) {
    left -= Math.max(demand[day - 1]!, 0) * policy.demandFactor;
    if (left <= reorderPoint) return day;
  }
  return days;
}

/** What ordering on a given day would buy, and when it would arrive. */
export function orderOn(item: Item, policy: Policy, day: number): PlannedOrder {
  const { targetLevel, position, leadTimeDays } = decide(item, policy);
  const used = extend(item.forecast, day).reduce((sum, v) => sum + Math.max(v, 0) * policy.demandFactor, 0);
  const left = Math.max(position - used, 0);
  return { day, quantity: roundUpToPack(targetLevel - left, item.moq, item.packSize), arrives: day + leadTimeDays };
}
