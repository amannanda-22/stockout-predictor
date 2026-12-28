"""Full training run: walk-forward evaluation, calibration, final model, parity cases."""

from __future__ import annotations

import json
from dataclasses import asdict
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from . import backtest as bt
from . import config, data, export, inventory, uncertainty
from .categories import CATEGORIES
from .features import FEATURES, REJECTED, Panel, build_panel, open_mask, rows_for_origin
from .models import DemandModel

SPANS = (7, 14, 28)
MIN_HISTORY_LIGHTGBM = 84


def clean(value):
    """JSON-safe copy: rounds floats and turns NaN into null."""
    if isinstance(value, dict):
        return {str(k): clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    if isinstance(value, (float, np.floating)):
        return None if not np.isfinite(value) else round(float(value), 6)
    if isinstance(value, np.integer):
        return int(value)
    return value


def bootstrap_gap(actual: np.ndarray, first: np.ndarray, second: np.ndarray, draws: int = 2000) -> dict:
    """95% interval for WAPE(first) - WAPE(second) on 28-day totals, resampling products."""
    a, f, s = (m.sum(axis=2) for m in (actual, first, second))
    known = np.isfinite(a)
    volume = np.where(known, a, 0).sum(axis=0)
    gap = np.where(known, np.abs(f - a) - np.abs(s - a), 0).sum(axis=0)
    pick = np.random.default_rng(config.SEED).integers(0, len(volume), (draws, len(volume)))
    sample = gap[pick].sum(axis=1) / volume[pick].sum(axis=1)
    return {"gap": float(gap.sum() / volume.sum()), "low": float(np.quantile(sample, 0.025)),
            "high": float(np.quantile(sample, 0.975))}


def evaluate(result: bt.Backtest, products: pd.DataFrame) -> tuple[dict, dict]:
    actual, main = result.actual, result.forecast["LightGBM"]
    error, level = actual - main, main.mean(axis=2)
    folds = len(result.origins)

    models = {}
    for name in bt.MODEL_NAMES:
        forecast = result.forecast[name]
        models[name] = {
            "daily": bt.score(actual, forecast),
            "totals": {str(s): bt.total_score(actual, forecast, s) for s in SPANS},
            "folds": [{"origin": str(o.date()), **bt.total_score(actual[i:i + 1], forecast[i:i + 1], 28),
                       "daily_wape": bt.score(actual[i], forecast[i])["wape"]} for i, o in enumerate(result.origins)],
        }
    categories = []
    for category in CATEGORIES:
        rows = (products["category"] == category).to_numpy()
        if rows.any():
            categories.append({"category": category, "products": int(rows.sum()), **{
                name: bt.total_score(actual[:, rows], result.forecast[name][:, rows], 28).get("wape")
                for name in bt.MODEL_NAMES}})

    # Interval calibration, always judged on a fold the factor was not fitted on.
    traded = np.stack([np.tile(open_mask(o.date(), config.HORIZON) > 0, (actual.shape[1], 1)) for o in result.origins])
    known = np.isfinite(actual) & traded
    raw_hit = (actual >= result.low) & (actual <= result.high)
    hits, widths = [], []
    for fold in range(folds):
        others = np.arange(folds) != fold
        k = known[others]
        factor = uncertainty.conformal_factor(actual[others][k], main[others][k], result.low[others][k], result.high[others][k], 0.8)
        low = np.maximum(main[fold] - factor * (main[fold] - result.low[fold]), 0)
        high = main[fold] + factor * (result.high[fold] - main[fold])
        inside = (actual[fold] >= low) & (actual[fold] <= high)
        hits.append(inside[known[fold]])
        widths.append((high - low)[known[fold]])
    factor = uncertainty.conformal_factor(actual[known], main[known], result.low[known], result.high[known], 0.8)

    sigma_rel, pooled = uncertainty.relative_sigma(error, level)
    gamma = uncertainty.growth_exponent(error, level, sigma_rel)
    coverage = uncertainty.service_coverage(error, main)

    standard = (error / (np.maximum(level, 0.25)[:, :, None] * sigma_rel[None, :, None]))[known]
    counts, edges = np.histogram(np.clip(standard, -3, 5), bins=32, range=(-3, 5))
    by_horizon = [bt.score(actual[:, :, h], main[:, :, h]).get("wape") if known[:, :, h].any() else None for h in range(config.HORIZON)]
    left, right = error[:, :, :-1], error[:, :, 1:]
    pair = np.isfinite(left) & np.isfinite(right)

    metrics = {
        "folds": folds, "horizon": config.HORIZON, "products": int(actual.shape[1]),
        "first_origin": str(result.origins[0].date()), "last_origin": str(result.origins[-1].date()),
        "models": models, "by_category": categories,
        "comparison": {n: bootstrap_gap(actual, main, result.forecast[n]) for n in bt.MODEL_NAMES[1:]},
        "interval": {"target": 0.8, "raw": float(raw_hit[known].mean()), "calibrated": float(np.concatenate(hits).mean()),
                     "by_fold": [float(h.mean()) for h in hits], "mean_width": float(np.concatenate(widths).mean()),
                     "factor": factor},
        "service": coverage,
        "residuals": {
            "bins": [{"from": float(a), "to": float(b), "share": float(c / counts.sum())} for a, b, c in zip(edges, edges[1:], counts)],
            "mean": float(standard.mean()), "skew": float(((standard - standard.mean()) ** 3).mean() / standard.std() ** 3),
            "lag1_correlation": float(np.corrcoef(left[pair], right[pair])[0, 1]),
        },
        "wape_by_horizon": by_horizon,
        "prophet_fallbacks": result.prophet_fallbacks,
    }
    per_product = {}
    for row, sku in enumerate(products["sku"]):
        if np.isfinite(actual[:, row]).any():
            per_product[sku] = bt.total_score(actual[:, row], main[:, row], 28).get("wape")
    calibration = {
        "family": uncertainty.choose_family(coverage), "gamma": gamma, "sigma_pooled": pooled,
        "interval_factor": factor, "level_floor": 0.25,
        "sigma_rel": {sku: float(s) for sku, s in zip(products["sku"], sigma_rel)},
        "wape_28": per_product,
        "evaluated_products": [sku for sku, k in zip(products["sku"], np.isfinite(actual).any(axis=(0, 2))) if k],
    }
    return clean(metrics), clean(calibration)


def ablation(panel: Panel) -> dict:
    """Compare feature sets on folds that end before the evaluation folds begin."""
    first = bt.fold_origins(panel)[0]
    origins = [first - config.HORIZON * k for k in range(6, 0, -1)]
    rows = {}
    for label, rejected in (("Selected features", False), ("With month, week of year, price level and age", True)):
        actual, forecast = [], []
        for t in origins:
            known = panel.until(panel.days[t])
            truth = panel.units[:, t + 1 : t + 1 + config.HORIZON].copy()
            truth[np.isfinite(known.units).sum(axis=1) < 28] = np.nan
            model = DemandModel.train(known, t, rejected=rejected, quantiles=False)
            actual.append(truth)
            forecast.append(model.predict(known, t)["mean"])
        a, f = np.stack(actual), np.stack(forecast)
        rows[label] = {"daily": bt.score(a, f)["wape"], "28": bt.total_score(a, f, 28)["wape"]}
    return clean({"origins": [str(panel.days[t].date()) for t in origins], "rejected": REJECTED, "results": rows})


def calibrated_interval(prediction: dict[str, np.ndarray], factor: float) -> dict[str, np.ndarray]:
    mean = prediction["mean"]
    return {"mean": mean, "low": np.maximum(mean - factor * (mean - prediction["low"]), 0),
            "high": mean + factor * (prediction["high"] - mean)}


def parity_cases(panel: Panel, model: DemandModel) -> dict:
    """Inputs and expected outputs that the TypeScript port must reproduce."""
    t = len(panel.days) - 1
    x, scale = rows_for_origin(panel, t, range(1, config.HORIZON + 1))
    forecast = model.predict(panel, t)
    picks = [0, 17, 58, 93, len(panel.skus) - 1]
    models = [{"sku": panel.skus[i], "scale": scale[i],
               "features": [[None if not np.isfinite(v) else float(v) for v in x[i * config.HORIZON + h]] for h in (0, 5, 13, 27)],
               "horizons": [1, 6, 14, 28],
               **{k: [float(v) for v in forecast[k][i]] for k in ("mean", "low", "high")}} for i in picks]

    rng = np.random.default_rng(7)
    cases = []
    for k in range(60):
        rate = float(rng.choice([0, 0.4, 3, 18, 140])) if k else 0.0
        daily = [round(float(v), 4) for v in rng.gamma(2, rate / 2, 28)] if rate else [0.0] * 28
        inbound = [inventory.Inbound(float(rng.integers(6, 400)), int(rng.integers(1, 30))) for _ in range(rng.integers(0, 3))]
        item = inventory.Item(
            on_hand=float(rng.integers(0, 60) * max(rate, 1)), forecast=daily, sigma_day=rate * float(rng.uniform(0.6, 2.2)),
            gamma=float(rng.uniform(0.5, 0.85)), lead_time_mean=float(rng.uniform(3, 30)), lead_time_sd=float(rng.uniform(0, 6)),
            moq=int(rng.choice([1, 12, 48])), pack_size=int(rng.choice([1, 6, 12])), inbound=inbound)
        policy = inventory.Policy(float(rng.choice([0.8, 0.9, 0.95, 0.99])), int(rng.choice([7, 14, 28, 56])),
                                  float(rng.choice([0.7, 1, 1.5])), float(rng.choice([0, 0, 5])))
        cases.append({"item": asdict(item), "policy": asdict(policy), "expected": inventory.decide(item, policy).as_dict()})
    return {"as_of": str(panel.days[t].date()), "models": models, "inventory": cases}


def model_id(day: pd.Timestamp) -> str:
    return f"lgbm-{day:%Y%m%d}"


def fit_final(panel: Panel) -> tuple[DemandModel, dict]:
    model = DemandModel.train(panel, len(panel.days) - 1)
    trained_through = panel.days[-1]
    return model, {
        "id": model_id(trained_through), "algorithm": "LightGBM (Tweedie mean, 10% and 90% quantiles)",
        "created_at": datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0),
        "trained_through": trained_through.date(), "training_rows": int(model.mean.train_rows),
    }


def run(with_prophet: bool = True, with_ablation: bool = False, workers: int = 4) -> None:
    products, daily = data.load_products(), data.load_daily()
    panel = build_panel(products, daily, CATEGORIES, config.REPLAY_START)
    config.ARTIFACT_DIR.mkdir(exist_ok=True)
    metrics_path = config.ARTIFACT_DIR / "metrics.json"

    print("Walk-forward evaluation")
    result = bt.run(panel, with_prophet=with_prophet, workers=workers)
    metrics, calibration = evaluate(result, products)

    previous = json.loads(metrics_path.read_text(encoding="utf-8")) if metrics_path.exists() else {}
    metrics["ablation"] = ablation(panel) if with_ablation else previous.get("ablation")

    print("Training the final model")
    model, info = fit_final(panel)
    metrics["importance"] = clean(model.importance())
    metrics["model"] = {"id": info["id"], "trained_through": str(info["trained_through"]),
                        "training_rows": info["training_rows"], "features": FEATURES}

    (config.ARTIFACT_DIR / "model.json.gz").write_bytes(export.pack(model))
    (config.ARTIFACT_DIR / "model_info.json").write_text(json.dumps(info, default=str, indent=2), encoding="utf-8")
    metrics_path.write_text(json.dumps(metrics, indent=1), encoding="utf-8")
    (config.ARTIFACT_DIR / "calibration.json").write_text(json.dumps(calibration, indent=1), encoding="utf-8")
    (config.ARTIFACT_DIR / "parity.json").write_text(json.dumps(parity_cases(panel, model)), encoding="utf-8")
    write_backtest(result, products)
    for name, row in metrics["models"].items():
        print(f"  {name:16s} daily WAPE {row['daily']['wape']:.3f}   28-day WAPE {row['totals']['28']['wape']:.3f}")


def write_backtest(result: bt.Backtest, products: pd.DataFrame, folds: int = 2) -> None:
    """Keep the last folds so the application can chart forecasts against what happened."""
    frames = []
    for i in range(len(result.origins) - folds, len(result.origins)):
        days = pd.date_range(result.origins[i] + pd.Timedelta(days=1), periods=config.HORIZON)
        frame = pd.DataFrame({
            "origin": str(result.origins[i].date()), "sku": np.repeat(products["sku"].to_numpy(), config.HORIZON),
            "date": np.tile(days.strftime("%Y-%m-%d"), len(products)), "actual": result.actual[i].ravel()})
        for name, column in zip(bt.MODEL_NAMES, ("lightgbm", "prophet", "weekday_average", "seasonal_naive")):
            frame[column] = result.forecast[name][i].ravel().round(2)
        frames.append(frame.dropna())
    pd.concat(frames).to_csv(config.ARTIFACT_DIR / "backtest.csv.gz", index=False, compression={"method": "gzip", "mtime": 0})
