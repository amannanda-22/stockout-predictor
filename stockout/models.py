"""Forecasting models: LightGBM (primary), Prophet and naive baselines."""

from __future__ import annotations

import logging
import warnings

import lightgbm as lgb
import numpy as np
import pandas as pd

from . import config
from .features import (
    CATEGORICAL, FEATURES, REJECTED, Panel, baseline_level, open_mask, rows_for_origin, training_rows, uk_holidays,
)

BASE_PARAMS = {
    "learning_rate": 0.03,
    "num_leaves": 15,
    "min_data_in_leaf": 1500,
    "feature_fraction": 0.5,
    "bagging_fraction": 0.7,
    "bagging_freq": 1,
    "lambda_l2": 50.0,
    "max_bin": 127,
    "verbosity": -1,
    "seed": config.SEED,
    "deterministic": True,
    "force_row_wise": True,
}
MEAN_ROUNDS = 120
QUANTILE_ROUNDS = 150
QUANTILE_SAMPLE = 0.35
MIN_HISTORY_PROPHET = 180


class DemandModel:
    """Three boosters: expected demand, and the 10th and 90th percentiles.

    The mean model starts from a smoothed weekday level and learns only the
    multiplicative correction to it, so with little signal it falls back to a
    sensible average instead of to the catalogue mean.
    """

    def __init__(self, mean: lgb.Booster, low: lgb.Booster, high: lgb.Booster):
        self.mean, self.low, self.high = mean, low, high

    @classmethod
    def train(cls, panel: Panel, cutoff: int, step: int = 3, rejected: bool = False, quantiles: bool = True):
        x, y, w = training_rows(panel, cutoff, step, rejected=rejected)
        names = FEATURES + (REJECTED if rejected else [])

        def fit(objective: dict, rounds: int, offset=None, rows=slice(None)) -> lgb.Booster:
            data = lgb.Dataset(x[rows], y[rows], weight=w[rows], init_score=offset, feature_name=names,
                               categorical_feature=CATEGORICAL)
            return lgb.train({**BASE_PARAMS, **objective}, data, rounds)

        mean = fit({"objective": "tweedie", "tweedie_variance_power": 1.5}, MEAN_ROUNDS, np.log(baseline_level(x)))
        mean.train_rows = len(y)
        if not quantiles:
            return cls(mean, mean, mean)
        # Quantile objectives re-sort every leaf, so they train on a sample of rows.
        sample = np.random.default_rng(config.SEED).random(len(y)) < QUANTILE_SAMPLE
        low, high = (
            fit({"objective": "quantile", "alpha": q}, QUANTILE_ROUNDS, rows=sample) for q in config.QUANTILES
        )
        return cls(mean, low, high)

    def predict(self, panel: Panel, t: int, horizon: int = config.HORIZON) -> dict[str, np.ndarray]:
        """Forecasts of shape (products, horizon) from origin day index t."""
        rejected = self.mean.num_feature() > len(FEATURES)
        x, scale = rows_for_origin(panel, t, range(1, horizon + 1), rejected)
        shape = (len(scale), horizon)
        unit = scale[:, None] * open_mask(panel.days[t].date(), horizon)
        mean = (np.exp(self.mean.predict(x, raw_score=True)) * baseline_level(x)).reshape(shape) * unit
        low, high = (np.maximum(m.predict(x).reshape(shape), 0) * unit for m in (self.low, self.high))
        return {"mean": mean, "low": np.minimum(low, mean), "high": np.maximum(high, mean)}

    def importance(self) -> list[dict]:
        gain = self.mean.feature_importance("gain")
        order = np.argsort(-gain)
        return [{"feature": FEATURES[i], "share": float(gain[i] / gain.sum())} for i in order]


def seasonal_naive(panel: Panel, t: int, horizon: int = config.HORIZON) -> np.ndarray:
    """Repeat the last observed week."""
    last_week = np.nan_to_num(panel.units[:, t - 6 : t + 1])
    return np.tile(last_week, (1, horizon // 7 + 1))[:, :horizon]


def weekday_average(panel: Panel, t: int, horizon: int = config.HORIZON) -> np.ndarray:
    """Mean of the last four same weekdays: a stronger, still simple baseline."""
    weeks = panel.units[:, t - 27 : t + 1].reshape(len(panel.skus), 4, 7)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        mean = np.nan_to_num(np.nanmean(weeks, axis=1))
    return np.tile(mean, (1, horizon // 7 + 1))[:, :horizon]


def prophet_forecast(days: pd.DatetimeIndex, units: np.ndarray, horizon: int = config.HORIZON) -> np.ndarray | None:
    """Prophet for one product. None when history is too short to fit weekly and yearly terms."""
    known = np.isfinite(units)
    if known.sum() < MIN_HISTORY_PROPHET:
        return None
    from prophet import Prophet

    logging.getLogger("cmdstanpy").setLevel(logging.ERROR)
    logging.getLogger("prophet").setLevel(logging.ERROR)
    frame = pd.DataFrame({"ds": days[known], "y": units[known]})
    bank_holidays = pd.DataFrame([{"ds": pd.Timestamp(d), "holiday": "bank_holiday"} for d in uk_holidays()])
    model = Prophet(
        weekly_seasonality=True,
        yearly_seasonality=bool(known.sum() >= 365),
        daily_seasonality=False,
        holidays=bank_holidays,
        uncertainty_samples=0,
        changepoint_prior_scale=0.05,
    )
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        model.fit(frame, seed=config.SEED)
        future = pd.DataFrame({"ds": pd.date_range(days[-1] + pd.Timedelta(days=1), periods=horizon)})
        return np.maximum(model.predict(future)["yhat"].to_numpy(), 0)


def _prophet_chunk(days, block):
    return [prophet_forecast(days, row) for row in block]


def prophet_all(panel: Panel, t: int, workers: int = 4) -> list[np.ndarray | None]:
    from joblib import Parallel, delayed

    days, units = panel.days[: t + 1], panel.units[:, : t + 1]
    chunks = np.array_split(units, min(len(units), workers * 3))
    parts = Parallel(n_jobs=workers)(delayed(_prophet_chunk)(days, c) for c in chunks)
    return [item for part in parts for item in part]
