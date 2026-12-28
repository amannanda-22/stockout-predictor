"""Walk-forward evaluation.

Each fold retrains on everything before its origin and forecasts the following
28 days. Origins are 28 days apart, so no test day is used twice and no model
ever sees its own future.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from . import config
from .features import Panel, open_mask
from .models import DemandModel, prophet_all, seasonal_naive, weekday_average

MODEL_NAMES = ["LightGBM", "Prophet", "Weekday average", "Seasonal naive"]


@dataclass
class Backtest:
    origins: list[pd.Timestamp]
    actual: np.ndarray  # (folds, products, horizon)
    forecast: dict[str, np.ndarray] = field(default_factory=dict)
    low: np.ndarray | None = None
    high: np.ndarray | None = None
    prophet_fallbacks: int = 0


def fold_origins(panel: Panel, folds: int = config.BACKTEST_FOLDS, end=config.REPLAY_START) -> list[int]:
    last = int(panel.days.get_loc(pd.Timestamp(end))) - config.HORIZON
    return [last - config.HORIZON * k for k in reversed(range(folds))]


def run(panel: Panel, with_prophet: bool = True, workers: int = 4, folds: int = config.BACKTEST_FOLDS) -> Backtest:
    origins = fold_origins(panel, folds)
    shape = (len(origins), len(panel.skus), config.HORIZON)
    result = Backtest([panel.days[t] for t in origins], np.full(shape, np.nan))
    for name in MODEL_NAMES:
        result.forecast[name] = np.full(shape, np.nan)
    result.low, result.high = np.full(shape, np.nan), np.full(shape, np.nan)

    for fold, t in enumerate(origins):
        started = time.perf_counter()
        known = panel.until(panel.days[t])
        sold_before = np.isfinite(known.units).sum(axis=1) >= 28
        actual = panel.units[:, t + 1 : t + 1 + config.HORIZON].copy()
        actual[~sold_before] = np.nan
        result.actual[fold] = actual

        model = DemandModel.train(known, t)
        predicted = model.predict(known, t)
        result.forecast["LightGBM"][fold] = predicted["mean"]
        result.low[fold], result.high[fold] = predicted["low"], predicted["high"]
        result.forecast["Seasonal naive"][fold] = seasonal_naive(known, t)
        result.forecast["Weekday average"][fold] = weekday_average(known, t)
        if with_prophet:
            for row, values in enumerate(prophet_all(known, t, workers)):
                if values is None:
                    result.prophet_fallbacks += int(sold_before[row])
                    values = result.forecast["Weekday average"][fold, row]
                result.forecast["Prophet"][fold, row] = values
        # Every model gets the same trading calendar, so none is penalised for it.
        trading = open_mask(panel.days[t].date(), config.HORIZON)
        for name in MODEL_NAMES:
            result.forecast[name][fold] *= trading
            result.forecast[name][fold][~sold_before] = np.nan
        print(f"  fold {fold + 1}/{len(origins)} origin {panel.days[t].date()} {time.perf_counter() - started:.1f}s", flush=True)
    return result


def score(actual: np.ndarray, forecast: np.ndarray) -> dict[str, float]:
    known = np.isfinite(actual) & np.isfinite(forecast)
    a, f = actual[known], forecast[known]
    if a.size == 0:
        return {}
    error = f - a
    both = np.abs(a) + np.abs(f)
    smape_rows = both > 0
    return {
        "mae": float(np.abs(error).mean()),
        "rmse": float(np.sqrt((error**2).mean())),
        "wape": float(np.abs(error).sum() / max(a.sum(), 1e-9)),
        "smape": float((2 * np.abs(error[smape_rows]) / both[smape_rows]).mean()) if smape_rows.any() else 0.0,
        "bias": float(error.sum() / max(a.sum(), 1e-9)),
        "n": int(a.size),
    }


def total_score(actual: np.ndarray, forecast: np.ndarray, span: int) -> dict[str, float]:
    """Error on demand summed over `span` days: what a purchase order depends on."""
    return score(actual[..., :span].sum(axis=-1), forecast[..., :span].sum(axis=-1))
