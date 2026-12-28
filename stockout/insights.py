"""Exploratory analysis of real demand, recomputed on every pipeline run."""

from __future__ import annotations

import json
from datetime import timedelta

import numpy as np
import pandas as pd
from statsmodels.tsa.seasonal import STL

from . import config
from .features import Panel, is_closed


def _open_days(panel: Panel) -> np.ndarray:
    return np.array([not is_closed(d.date()) for d in panel.days])


def seasonality(panel: Panel, names: list[str]) -> dict:
    total = np.nansum(panel.units, axis=0)
    open_day = _open_days(panel)
    recent = np.arange(len(total)) >= len(total) - 364
    use = open_day & recent
    average = total[use].mean()
    weekday = panel.days.weekday.to_numpy()
    by_day = [{"day": d, "index": float(total[use & (weekday == d)].mean() / average) if (use & (weekday == d)).any() else 0.0}
              for d in range(7)]
    # Month effect from products sold throughout, so catalogue growth is not read as seasonality.
    steady = np.isfinite(panel.units[:, 0])
    months = pd.Series(np.nansum(panel.units[steady], axis=0)[open_day], index=panel.days[open_day])
    monthly = months.groupby([months.index.year, months.index.month]).mean()
    by_month = [{"year": int(y), "month": int(m), "units_per_open_day": float(v)} for (y, m), v in monthly.items()]
    by_category = {}
    for code, name in enumerate(names):
        rows = panel.categories == code
        if not rows.any():
            continue
        weekly = pd.Series(np.nansum(panel.units[rows], axis=0), index=panel.days).resample("W").sum().iloc[-53:-1]
        by_category[name] = [{"week": str(k.date()), "units": float(v)} for k, v in weekly.items()]
    return {"weekday": by_day, "month": by_month, "category_weekly": by_category}


def decomposition(panel: Panel) -> dict:
    """STL on catalogue demand per open day, with a six-day trading week."""
    open_day = _open_days(panel)
    series = pd.Series(np.nansum(panel.units, axis=0)[open_day], index=panel.days[open_day]).iloc[-300:]
    fit = STL(np.log1p(series.to_numpy()), period=6, robust=True).fit()
    noise = np.var(fit.resid)
    return {
        "scale": "log(1 + units)",
        "trend_strength": float(max(0, 1 - noise / np.var(fit.resid + fit.trend))),
        "seasonal_strength": float(max(0, 1 - noise / np.var(fit.resid + fit.seasonal))),
        "points": [
            {"date": str(d.date()), "observed": float(np.log1p(o)), "trend": float(t), "seasonal": float(s), "residual": float(r)}
            for d, o, t, s, r in zip(series.index, series, fit.trend, fit.seasonal, fit.resid)
        ],
    }


def outliers(panel: Panel, products: pd.DataFrame, limit: int = 12) -> dict:
    """Days whose log demand sits more than 3.5 robust deviations above the product's own median."""
    found, tested = [], 0
    first = max(0, len(panel.days) - 180)
    for row, product in enumerate(products.itertuples()):
        values = panel.units[row, first:]
        sold = np.isfinite(values) & (values > 0)
        if sold.sum() < 20:
            continue
        logs = np.log(values[sold])
        median = np.median(logs)
        spread = max(np.median(np.abs(logs - median)) * 1.4826, 0.2)
        score = (np.log(np.where(sold, values, np.nan)) - median) / spread
        tested += int(sold.sum())
        for i in np.flatnonzero(np.nan_to_num(score) > 3.5):
            found.append({"sku": product.sku, "name": product.name, "date": str(panel.days[first + i].date()),
                          "units": float(values[i]), "typical": float(np.exp(median)), "score": float(score[i])})
    found.sort(key=lambda o: -o["score"])
    return {"tested_days": tested, "found": len(found), "largest": found[:limit]}


def distribution(panel: Panel) -> dict:
    """Shape of daily demand: how often zero, how over-dispersed."""
    window = panel.units[:, -182:][:, _open_days(panel)[-182:]]
    values = window[np.isfinite(window)]
    edges = [0, 1, 2, 5, 10, 20, 50, 100, 200, 500, np.inf]
    counts, _ = np.histogram(values, bins=edges)
    labels = ["0", "1", "2-4", "5-9", "10-19", "20-49", "50-99", "100-199", "200-499", "500+"]
    mean, variance = np.nanmean(window, axis=1), np.nanvar(window, axis=1)
    return {
        "bins": [{"label": l, "share": float(c / values.size)} for l, c in zip(labels, counts)],
        "zero_share": float((values == 0).mean()),
        "median_dispersion": float(np.nanmedian(variance / np.maximum(mean, 1e-9))),
        "product_days": int(values.size),
    }


def compute(panel: Panel, products: pd.DataFrame, category_names: list[str]) -> dict[str, dict]:
    quality = json.loads((config.PROCESSED_DIR / "quality.json").read_text(encoding="utf-8"))
    start, end = panel.days[0].date(), panel.days[-1].date()
    expected = sum(not is_closed(start + timedelta(days=i)) for i in range((end - start).days + 1))
    quality["expected_trading_days"] = expected
    return {
        "quality": quality,
        "seasonality": seasonality(panel, category_names),
        "decomposition": decomposition(panel),
        "outliers": outliers(panel, products),
        "distribution": distribution(panel),
    }
