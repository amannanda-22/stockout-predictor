import math

import numpy as np
import pytest
from scipy import stats

from stockout.inventory import Inbound, Item, Policy, decide, demand_quantile, exceedance, extend, round_up_to_pack, shortfall


def item(**change) -> Item:
    base = dict(on_hand=300, forecast=[10.0] * 28, sigma_day=6.0, gamma=0.7, lead_time_mean=10, lead_time_sd=2, moq=12, pack_size=6)
    return Item(**{**base, **change})


def test_worked_example():
    """Hand calculation: 10 a day, 10-day lead time, sigma 6 * 10^0.7, lead-time spread 2 days."""
    d = decide(item(on_hand=50))
    sd = math.sqrt((6 * 10**0.7) ** 2 + (10 * 2) ** 2)
    assert d.lead_time_demand == pytest.approx(100)
    assert d.lead_time_sigma == pytest.approx(sd)
    shape = (100 / sd) ** 2
    assert d.reorder_point == pytest.approx(stats.gamma.ppf(0.95, shape, scale=100 / shape))
    assert d.safety_stock == pytest.approx(d.reorder_point - 100)
    raw = 380 + d.safety_stock - 50  # 38 days of demand plus safety stock, less stock
    assert d.raw_quantity == pytest.approx(raw)
    assert d.order_quantity == math.ceil(raw / 6) * 6
    assert d.stockout_day == 6


def test_healthy_stock_orders_nothing():
    d = decide(item(on_hand=600))
    assert (d.order_quantity, d.status) == (0, "healthy")
    assert d.order_in_days > 7


def test_low_stock_is_critical():
    d = decide(item(on_hand=20))
    assert d.status == "critical" and d.stockout_probability > 0.9 and d.order_quantity > 0


def test_demand_increase_raises_every_quantity():
    base, higher = decide(item(on_hand=150)), decide(item(on_hand=150), Policy(demand_factor=1.5))
    assert higher.safety_stock > base.safety_stock
    assert higher.reorder_point == pytest.approx(1.5 * base.reorder_point, rel=0.02)
    assert higher.stockout_probability > base.stockout_probability
    assert higher.stockout_day < base.stockout_day


def test_longer_lead_time_raises_the_reorder_point():
    assert decide(item(), Policy(lead_time_extra=7)).reorder_point > decide(item()).reorder_point


def test_higher_service_level_raises_safety_stock():
    levels = [decide(item(), Policy(service_level=p)).safety_stock for p in (0.8, 0.9, 0.95, 0.99)]
    assert levels == sorted(levels) and levels[0] < levels[-1]


def test_incoming_order_prevents_a_duplicate():
    without = decide(item(on_hand=80))
    assert without.order_quantity > 0
    covered = decide(item(on_hand=80, inbound=[Inbound(400, 4)]))
    assert covered.order_quantity == 0
    assert covered.stockout_probability < without.stockout_probability


def test_late_incoming_order_does_not_hide_the_gap():
    d = decide(item(on_hand=20, inbound=[Inbound(400, 9)]))
    assert d.order_quantity == 0 and d.status == "critical"
    assert d.stockout_day == 3


def test_zero_demand():
    d = decide(item(forecast=[0.0] * 28, on_hand=40, sigma_day=0.4))
    assert d.order_quantity == 0 and d.stockout_probability == 0
    assert d.days_of_cover is None and d.stockout_day is None


def test_overstock_is_flagged():
    d = decide(item(on_hand=2000))
    assert d.overstocked and d.order_quantity == 0


def test_quantity_respects_minimum_and_pack():
    assert round_up_to_pack(5, 24, 12) == 24
    assert round_up_to_pack(25, 24, 12) == 36
    assert round_up_to_pack(0, 24, 12) == 0
    assert round_up_to_pack(36.0000000000001, 12, 12) == 36


def test_forecast_extension_repeats_the_last_week():
    forecast = [float(i) for i in range(28)]
    assert extend(forecast, 37)[28:] == [21, 22, 23, 24, 25, 26, 27, 21, 22]


def test_gamma_formulas_match_simulation():
    draws = np.random.default_rng(1).gamma(4.0, 25.0, 400_000)  # mean 100, sd 50
    assert exceedance(100, 50, 150) == pytest.approx((draws > 150).mean(), abs=0.003)
    assert shortfall(100, 50, 150) == pytest.approx(np.maximum(draws - 150, 0).mean(), abs=0.1)
    assert demand_quantile(100, 50, 0.95) == pytest.approx(np.quantile(draws, 0.95), rel=0.01)
