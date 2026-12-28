"""Leak-free features for direct multi-horizon forecasting.

One row describes one (product, origin day, horizon) triple. Every value is
computed from sales up to and including the origin, plus facts about the target
day that are known in advance (its weekday, month, bank holidays). There is no
recursion, so a forecast error on day 3 never feeds the forecast for day 4.

Volumes are divided by the product's own recent level ("scale"), which lets one
global model learn from products that sell 2 a day and 200 a day alike.

server/lib/features.ts is a line-for-line port of `rows_for_origin`. The parity
fixtures written by train_models.py keep the two in step.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from functools import lru_cache

import holidays
import numpy as np
import pandas as pd

from . import config

FEATURES = [
    "horizon", "day_of_week", "is_weekend", "after_holiday",
    "lag_1", "lag_7", "lag_14", "lag_28", "lag_56",
    "mean_7", "mean_28", "mean_56", "std_7", "std_28", "ewm_7", "ewm_28", "zero_share_28",
    "weekday_last", "weekday_mean_4", "weekday_mean_8",
    "last_year_level", "last_year_lift", "market_year_lift",
    "price_ratio", "price_drop", "log_scale", "category",
]
# Tried and dropped: with under two years of history these let the model memorise
# individual products and months. train_models.py --ablation reproduces the test.
REJECTED = ["month", "week_of_year", "price", "age_days"]
CATEGORICAL = ["category"]
EWM_WINDOW = 112


@lru_cache(maxsize=1)
def uk_holidays() -> dict[date, str]:
    found = holidays.country_holidays("GB", subdiv="ENG", years=range(2009, 2013))
    return {day: name for day, name in found.items()}


def is_closed(day: date) -> bool:
    """Days the shop is known in advance to take no orders.

    Saturdays, English bank holidays, Easter Sunday and 24 December to
    3 January. Verified against the 604 trading days in the source data.
    """
    if day.weekday() == 5 or day in uk_holidays():
        return True
    if (day.month, day.day) >= (12, 24) or (day.month, day.day) <= (1, 3):
        return True
    return uk_holidays().get(day - timedelta(days=2)) == "Good Friday"


@dataclass
class Panel:
    """Sales as a products-by-days matrix. Days before a product's first sale are NaN."""

    skus: list[str]
    categories: np.ndarray
    days: pd.DatetimeIndex
    units: np.ndarray
    price: np.ndarray

    def until(self, day: pd.Timestamp) -> "Panel":
        n = int(self.days.searchsorted(day, side="right"))
        return Panel(self.skus, self.categories, self.days[:n], self.units[:, :n], self.price[:, :n])


def build_panel(products: pd.DataFrame, daily: pd.DataFrame, category_names: list[str], last_day=None) -> Panel:
    end = pd.Timestamp(last_day) if last_day is not None else daily["date"].max()
    days = pd.date_range(daily["date"].min(), end, freq="D")
    skus = products["sku"].tolist()
    inside = daily[daily["date"] <= end]
    units = inside.pivot(index="sku", columns="date", values="units").reindex(index=skus, columns=days)
    price = inside.pivot(index="sku", columns="date", values="price").reindex(index=skus, columns=days)
    values = units.fillna(0.0).to_numpy(float)
    first = units.notna().to_numpy().argmax(axis=1)
    for row, start in enumerate(first):
        values[row, :start] = np.nan
    codes = products["category"].map({name: i for i, name in enumerate(category_names)}).to_numpy()
    return Panel(skus, codes, days, values, price.ffill(axis=1).to_numpy(float))


def _window_mean(block: np.ndarray, minimum: int = 3) -> np.ndarray:
    count = np.isfinite(block).sum(axis=1)
    total = np.nansum(block, axis=1)
    return np.where(count >= minimum, total / np.maximum(count, 1), np.nan)


def _window_std(block: np.ndarray, minimum: int = 3) -> np.ndarray:
    """Population standard deviation over the known days."""
    mean = _window_mean(block, minimum)
    count = np.isfinite(block).sum(axis=1)
    square = np.nansum((block - mean[:, None]) ** 2, axis=1)
    return np.where(count >= minimum, np.sqrt(square / np.maximum(count, 1)), np.nan)


def _ewm(block: np.ndarray, span: int) -> np.ndarray:
    alpha = 2.0 / (span + 1.0)
    state = np.full(block.shape[0], np.nan)
    for column in range(block.shape[1]):
        value = block[:, column]
        known = np.isfinite(value)
        started = np.isfinite(state)
        state = np.where(known & started, alpha * value + (1 - alpha) * state, np.where(known, value, state))
    return state


def _slice(units: np.ndarray, start: int, stop: int) -> np.ndarray:
    """Columns [start, stop), padded with NaN where history does not reach."""
    n, total = units.shape
    out = np.full((n, stop - start), np.nan)
    lo, hi = max(start, 0), min(stop, total)
    if hi > lo:
        out[:, lo - start : hi - start] = units[:, lo:hi]
    return out


def product_scale(units: np.ndarray, t: int) -> np.ndarray:
    scale = _window_mean(_slice(units, t - 55, t + 1))
    return np.maximum(np.where(np.isfinite(scale), scale, 1.0), 0.5)


def _market_mean(market: np.ndarray, start: int, stop: int) -> float:
    return float(market[start:stop].mean()) if start >= 0 else float("nan")


def rows_for_origin(
    panel: Panel, t: int, horizons: range | list[int], rejected: bool = False
) -> tuple[np.ndarray, np.ndarray]:
    """Feature matrix (products * horizons, features) and the per-product scale."""
    units, price = panel.units[:, : t + 1], panel.price[:, : t + 1]
    n = units.shape[0]
    scale = product_scale(units, t)
    origin_day = panel.days[0].date() + timedelta(days=t)
    market = np.nansum(units, axis=0)

    def lag(k: int) -> np.ndarray:
        return _slice(units, t - k + 1, t - k + 2)[:, 0] / scale

    last28 = _slice(units, t - 27, t + 1)
    count28 = np.isfinite(last28).sum(axis=1)
    history = _slice(units, t - EWM_WINDOW + 1, t + 1)
    with np.errstate(all="ignore"):
        ratio = price[:, t] / _window_mean(_slice(price, t - 89, t + 1), 1)
    last_year_base = _window_mean(_slice(units, t - 391, t - 363), 14)
    market_base = _market_mean(market, t - 391, t - 363)

    at_origin = np.column_stack([
        lag(1), lag(7), lag(14), lag(28), lag(56),
        _window_mean(_slice(units, t - 6, t + 1)) / scale,
        _window_mean(last28) / scale,
        _window_mean(_slice(units, t - 55, t + 1)) / scale,
        _window_std(_slice(units, t - 6, t + 1)) / scale,
        _window_std(last28) / scale,
        _ewm(history, 7) / scale,
        _ewm(history, 28) / scale,
        np.where(count28 >= 3, (last28 == 0).sum(axis=1) / np.maximum(count28, 1), np.nan),
    ])
    static = np.column_stack([
        ratio, np.where(np.isfinite(ratio), (ratio < 0.9).astype(float), np.nan),
        np.log(scale), panel.categories.astype(float),
    ])

    blocks = []
    for h in horizons:
        ahead = t + h
        target = origin_day + timedelta(days=h)
        weeks_back = (h + 6) // 7
        weekday = np.column_stack([
            _slice(units, ahead - 7 * (weeks_back + k), ahead - 7 * (weeks_back + k) + 1)[:, 0] for k in range(8)
        ])
        # 52 weeks earlier. Always known at the origin, because h <= 28.
        year_level = _window_mean(_slice(units, ahead - 367, ahead - 360), 3)
        year_near = _window_mean(_slice(units, ahead - 378, ahead - 349), 14)
        market_near = _market_mean(market, ahead - 378, ahead - 349)
        with np.errstate(all="ignore"):
            lift = np.where(last_year_base > 0, np.minimum(year_near / last_year_base, 10.0), np.nan)
        calendar = [h, target.weekday(), float(target.weekday() >= 5),
                    float((target - timedelta(days=1)) in uk_holidays())]
        columns = [
            np.tile(np.array(calendar, float), (n, 1)),
            at_origin,
            weekday[:, 0] / scale, _window_mean(weekday[:, :4], 1) / scale, _window_mean(weekday, 1) / scale,
            year_level / scale, lift, np.full(n, market_near / market_base if market_base else np.nan),
            static,
        ]
        if rejected:
            first = np.isfinite(units).argmax(axis=1)
            columns += [np.full(n, target.month), np.full(n, target.isocalendar().week), price[:, t],
                        np.minimum(t - first, 800)]
        blocks.append(np.column_stack(columns))
    width = blocks[0].shape[1]
    return np.stack(blocks, axis=1).reshape(n * len(blocks), width), scale


def baseline_level(x: np.ndarray) -> np.ndarray:
    """Smoothed weekday level the mean model starts from, on the scaled axis."""
    weekday, month = x[:, FEATURES.index("weekday_mean_8")], x[:, FEATURES.index("mean_28")]
    return np.maximum(np.nan_to_num(0.5 * weekday + 0.5 * month, nan=1.0), 0.05)


def open_mask(origin: date, horizon: int) -> np.ndarray:
    """1.0 for each forecast day the shop is open, else 0.0."""
    return np.array([0.0 if is_closed(origin + timedelta(days=h)) else 1.0 for h in range(1, horizon + 1)])


def training_rows(panel: Panel, cutoff: int, step: int = 3, start: int = 63, rejected: bool = False) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Rows whose target day is on or before `cutoff`. Returns X, scaled y, weight."""
    xs, ys, ws = [], [], []
    first_day = panel.days[0].date()
    for t in range(cutoff - 1, start, -step):
        horizons = [h for h in range(1, min(config.HORIZON, cutoff - t) + 1)
                    if not is_closed(first_day + timedelta(days=t + h))]
        if not horizons:
            continue
        x, scale = rows_for_origin(panel, t, horizons, rejected)
        y = panel.units[:, [t + h for h in horizons]].reshape(-1)
        s = np.repeat(scale, len(horizons))
        history = np.repeat(np.isfinite(panel.units[:, : t + 1]).sum(axis=1), len(horizons))
        good = np.isfinite(y) & (history >= 28)
        xs.append(x[good])
        ys.append(y[good] / s[good])
        ws.append(np.sqrt(s[good]))
    return np.concatenate(xs), np.concatenate(ys), np.concatenate(ws)
