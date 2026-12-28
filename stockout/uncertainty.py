"""How wrong are the forecasts, and what does that mean for a lead time?

Daily intervals come from quantile boosters, widened until they cover what they
promise (conformal calibration on walk-forward errors).

Lead-time uncertainty is not a sum of daily intervals. Errors on neighbouring
days are correlated: a product that sells above forecast today tends to do so
tomorrow. We therefore measure the spread of *cumulative* walk-forward error
directly and describe it with a growth law

    sigma(L) = sigma_day * L ** gamma

gamma = 0.5 would mean independent daily errors. The fitted value is larger.
"""

from __future__ import annotations

import numpy as np
from scipy import stats

SHRINKAGE = 60.0  # daily errors of evidence at which a product's own spread gets half the weight


def conformal_factor(actual: np.ndarray, mean: np.ndarray, low: np.ndarray, high: np.ndarray, target: float) -> float:
    """Multiplier on the interval half-widths that gives `target` coverage."""
    above, below = np.maximum(high - mean, 1e-6), np.maximum(mean - low, 1e-6)
    score = np.where(actual >= mean, (actual - mean) / above, (mean - actual) / below).ravel()
    score = score[np.isfinite(score)]
    rank = min(1.0, np.ceil((len(score) + 1) * target) / len(score))
    return float(np.quantile(score, rank))


def relative_sigma(error: np.ndarray, level: np.ndarray) -> tuple[np.ndarray, float]:
    """Daily error spread per product, as a multiple of its forecast level.

    error: (folds, products, horizon); level: (folds, products) mean forecast.
    A product's own estimate is shrunk toward the catalogue median in proportion
    to how little evidence it has.
    """
    scaled = error / np.maximum(level, 0.25)[:, :, None]
    n = np.isfinite(scaled).sum(axis=(0, 2))
    with np.errstate(all="ignore"):
        own = np.sqrt(np.nansum(scaled**2, axis=(0, 2)) / np.maximum(n, 1))
    pooled = float(np.median(own[n > 0]))
    weight = n / (n + SHRINKAGE)
    return np.where(n > 0, weight * own + (1 - weight) * pooled, pooled), pooled


def growth_exponent(error: np.ndarray, level: np.ndarray, sigma_rel: np.ndarray) -> float:
    """Fit gamma from the spread of cumulative standardised errors."""
    standard = error / (np.maximum(level, 0.25)[:, :, None] * sigma_rel[None, :, None])
    cumulative = np.cumsum(standard, axis=2)
    horizon = error.shape[2]
    spans = np.arange(1, horizon + 1)
    spread = np.array([np.sqrt(np.nanmean(cumulative[:, :, h - 1] ** 2)) for h in spans])
    use = spans >= 3
    gamma = np.polyfit(np.log(spans[use]), np.log(spread[use]), 1)[0]
    return float(np.clip(gamma, 0.5, 1.0))


def demand_quantile(mean: np.ndarray, sd: np.ndarray, p: float, family: str) -> np.ndarray:
    mean = np.maximum(np.asarray(mean, float), 1e-9)
    sd = np.maximum(np.asarray(sd, float), 1e-9)
    if family == "normal":
        return mean + stats.norm.ppf(p) * sd
    shape = (mean / sd) ** 2
    return stats.gamma.ppf(p, shape, scale=mean / shape)


def service_coverage(
    error: np.ndarray, forecast: np.ndarray, levels=(0.8, 0.9, 0.95, 0.975, 0.99), spans=(7, 14, 21, 28)
) -> list[dict]:
    """Leave-one-fold-out check: how often was demand covered at each service level?"""
    folds = error.shape[0]
    level = forecast.mean(axis=2)
    results = []
    for family in ("normal", "gamma"):
        hits = {(p, s): [] for p in levels for s in spans}
        for fold in range(folds):
            others = [f for f in range(folds) if f != fold]
            sigma_rel, _ = relative_sigma(error[others], level[others])
            gamma = growth_exponent(error[others], level[others], sigma_rel)
            for span in spans:
                mean = forecast[fold, :, :span].sum(axis=1)
                actual = mean + error[fold, :, :span].sum(axis=1)
                sd = sigma_rel * np.maximum(level[fold], 0.25) * span**gamma
                known = np.isfinite(actual)
                for p in levels:
                    hits[(p, span)].append((actual <= demand_quantile(mean, sd, p, family))[known])
        for (p, span), parts in hits.items():
            joined = np.concatenate(parts)
            results.append({"family": family, "target": p, "days": span, "achieved": float(joined.mean()), "n": len(joined)})
    return results


def choose_family(coverage: list[dict]) -> str:
    """The family whose achieved service is closest to target at 90-99 percent."""
    def miss(family: str) -> float:
        rows = [r for r in coverage if r["family"] == family and r["target"] >= 0.9]
        return float(np.mean([abs(r["achieved"] - r["target"]) for r in rows]))

    return min(("normal", "gamma"), key=miss)
