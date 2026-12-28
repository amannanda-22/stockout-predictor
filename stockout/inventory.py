"""Reorder mathematics.

Everything here is closed form, so the same numbers can be recomputed instantly
when a user moves a slider. server/lib/inventory.ts is a port of this file, and
artifacts/parity.json holds cases both implementations must agree on.

Notation
  mu(L)     expected demand over the next L days (sum of the daily forecast)
  sigma(L)  spread of that total: sigma_day * L ** gamma
  s_L       standard deviation of the supplier's lead time, in days

Lead-time demand has mean mu(L) and variance

    sigma(L)^2 + rate^2 * s_L^2          rate = mu(L) / L

and is modelled as a Gamma variable: demand cannot be negative and its upper
tail is longer than a Normal's. Walk-forward coverage chose Gamma over Normal.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field

from scipy import special, stats

from . import config


@dataclass
class Inbound:
    quantity: float
    days_until: int


@dataclass
class Item:
    on_hand: float
    forecast: list[float]
    sigma_day: float
    gamma: float
    lead_time_mean: float
    lead_time_sd: float
    moq: int = 1
    pack_size: int = 1
    inbound: list[Inbound] = field(default_factory=list)


@dataclass
class Policy:
    service_level: float = config.SERVICE_LEVEL
    cover_days: int = config.TARGET_COVER_DAYS
    demand_factor: float = 1.0
    lead_time_extra: float = 0.0


@dataclass
class Decision:
    lead_time_days: int
    lead_time_demand: float
    lead_time_sigma: float
    safety_stock: float
    reorder_point: float
    target_level: float
    position: float
    inbound_quantity: float
    raw_quantity: float
    order_quantity: int
    days_of_cover: float | None
    stockout_day: int | None
    stockout_probability: float
    expected_shortfall: float
    order_in_days: int | None
    status: str
    overstocked: bool

    def as_dict(self) -> dict:
        return asdict(self)


def extend(forecast: list[float], days: int) -> list[float]:
    """Repeat the final forecast week when a lead time runs past the horizon."""
    out = list(forecast[:days])
    week = forecast[-7:]
    while len(out) < days:
        out.append(week[(len(out) - len(forecast)) % 7])
    return out


def gamma_parameters(mean: float, sd: float) -> tuple[float, float]:
    shape = (mean / sd) ** 2
    return shape, mean / shape


def demand_quantile(mean: float, sd: float, p: float) -> float:
    if mean <= 0:
        return 0.0
    if sd <= 0:
        return mean
    shape, scale = gamma_parameters(mean, sd)
    return float(stats.gamma.ppf(p, shape, scale=scale))


def exceedance(mean: float, sd: float, stock: float) -> float:
    """P(demand > stock)."""
    if stock <= 0:
        return 1.0 if mean > 0 else 0.0
    if mean <= 0:
        return 0.0
    if sd <= 0:
        return 1.0 if mean > stock else 0.0
    shape, scale = gamma_parameters(mean, sd)
    return float(special.gammaincc(shape, stock / scale))


def shortfall(mean: float, sd: float, stock: float) -> float:
    """E[max(demand - stock, 0)], the Gamma loss function."""
    if mean <= 0:
        return 0.0
    if stock <= 0:
        return mean - stock
    if sd <= 0:
        return max(mean - stock, 0.0)
    shape, scale = gamma_parameters(mean, sd)
    x = stock / scale
    return float(max(mean * special.gammaincc(shape + 1, x) - stock * special.gammaincc(shape, x), 0.0))


def round_up_to_pack(quantity: float, moq: int, pack: int) -> int:
    if quantity <= 0:
        return 0
    return int(math.ceil(round(max(quantity, moq) / pack, 9)) * pack)


def decide(item: Item, policy: Policy = Policy()) -> Decision:
    lead = max(1, math.ceil(item.lead_time_mean + policy.lead_time_extra))
    span = max(lead + policy.cover_days, 120)
    daily = [max(v, 0.0) * policy.demand_factor for v in extend(item.forecast, span)]
    cumulative = [0.0]
    for value in daily:
        cumulative.append(cumulative[-1] + value)
    sigma_day = item.sigma_day * policy.demand_factor

    def spread(days: int) -> float:
        return sigma_day * days**item.gamma

    mu = cumulative[lead]
    rate = mu / lead
    sd = math.sqrt(spread(lead) ** 2 + (rate * item.lead_time_sd) ** 2)
    safety = max(demand_quantile(mu, sd, policy.service_level) - mu, 0.0)
    reorder_point = mu + safety
    target = cumulative[lead + policy.cover_days] + safety

    inbound = sorted((i for i in item.inbound if i.quantity > 0), key=lambda i: i.days_until)
    incoming = sum(i.quantity for i in inbound)
    position = item.on_hand + incoming
    raw = target - position if position <= reorder_point else 0.0
    quantity = round_up_to_pack(raw, item.moq, item.pack_size)

    # Walk the expected path, adding deliveries on the morning they arrive.
    def supply(day: int) -> float:
        return item.on_hand + sum(i.quantity for i in inbound if i.days_until <= day)

    stockout_day = next((d for d in range(1, span + 1) if daily[d - 1] > 0 and supply(d) < cumulative[d]), None)
    average = cumulative[28] / 28
    cover = item.on_hand / average if average > 0 else None

    # Shortage risk before an order placed today could arrive. Risk peaks just
    # before each delivery, so those are the only moments worth checking.
    moments = {lead} | {i.days_until - 1 for i in inbound if 1 < i.days_until <= lead}
    risk, lost = 0.0, 0.0
    for day in sorted(moments):
        extra = rate * item.lead_time_sd if day == lead else 0.0
        day_sd = math.sqrt(spread(day) ** 2 + extra**2)
        stock = item.on_hand + sum(i.quantity for i in inbound if i.days_until <= day)
        risk = max(risk, exceedance(cumulative[day], day_sd, stock))
        lost = max(lost, shortfall(cumulative[day], day_sd, stock))

    # The first day the expected position falls to the reorder point.
    order_in = next((d for d in range(0, span + 1) if position - cumulative[d] <= reorder_point), None)

    overstocked = cover is not None and cover > config.OVERSTOCK_COVER_DAYS
    if risk >= 0.5:
        status = "critical"
    elif quantity > 0:
        status = "reorder"
    elif risk >= 1 - policy.service_level or (order_in is not None and order_in <= 7):
        status = "watch"
    else:
        status = "healthy"
    return Decision(lead, mu, sd, safety, reorder_point, target, position, incoming, raw, quantity, cover,
                    stockout_day, risk, lost, order_in, status, overstocked)
