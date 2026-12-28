import gzip
import json
from datetime import timedelta

import numpy as np
import pandas as pd
import pytest

from stockout import backtest, config, export, training, uncertainty
from stockout.features import FEATURES, open_mask, rows_for_origin, training_rows
from stockout.models import DemandModel, prophet_forecast, seasonal_naive, weekday_average


def test_features_never_look_past_the_origin(panel):
    """Corrupt everything after the origin: the features must not move."""
    t = len(panel.days) - 40
    before, _ = rows_for_origin(panel, t, range(1, 29))
    changed = panel.until(panel.days[-1])
    changed.units, changed.price = panel.units.copy(), panel.price.copy()
    changed.units[:, t + 1 :] = 1e6
    changed.price[:, t + 1 :] = 1e6
    after, _ = rows_for_origin(changed, t, range(1, 29))
    np.testing.assert_array_equal(before, after)


def test_lag_features_point_at_the_right_days(panel):
    t = len(panel.days) - 1
    x, scale = rows_for_origin(panel, t, [1, 10])
    row = x[0]
    at = lambda name: row[FEATURES.index(name)] * scale[0]
    assert at("lag_1") == pytest.approx(panel.units[0, t])
    assert at("lag_7") == pytest.approx(panel.units[0, t - 6])
    assert at("mean_28") == pytest.approx(panel.units[0, t - 27 : t + 1].mean())
    assert at("weekday_last") == pytest.approx(panel.units[0, t + 1 - 7])
    ten = x[1]
    assert ten[FEATURES.index("weekday_last")] * scale[0] == pytest.approx(panel.units[0, t + 10 - 14])


def test_training_targets_stay_inside_the_cutoff(small_panel):
    cutoff = 200
    spoiled = small_panel.until(small_panel.days[-1])
    spoiled.units = small_panel.units.copy()
    spoiled.units[:, cutoff + 1 :] = 1e6
    x, y, _ = training_rows(spoiled, cutoff)
    assert len(x) == len(y) > 0
    assert y.max() < 1e4


@pytest.fixture(scope="module")
def small_model(small_panel):
    return DemandModel.train(small_panel, len(small_panel.days) - 1, step=6)


def test_forecast_shape_order_and_closed_days(small_panel, small_model):
    t = len(small_panel.days) - 1
    p = small_model.predict(small_panel, t)
    assert p["mean"].shape == (len(small_panel.skus), 28)
    assert (p["low"] <= p["mean"]).all() and (p["mean"] <= p["high"]).all() and (p["low"] >= 0).all()
    closed = open_mask(small_panel.days[t].date(), 28) == 0
    assert closed.any() and (p["mean"][:, closed] == 0).all()


def test_a_demand_jump_raises_the_forecast(small_panel, small_model):
    t = len(small_panel.days) - 1
    jumped = small_panel.until(small_panel.days[-1])
    jumped.units = small_panel.units.copy()
    jumped.units[:, -21:] *= 3
    assert small_model.predict(jumped, t)["mean"].sum() > 1.3 * small_model.predict(small_panel, t)["mean"].sum()


def test_zero_demand_gives_a_near_zero_forecast(small_panel, small_model):
    quiet = small_panel.until(small_panel.days[-1])
    quiet.units = np.where(np.isfinite(small_panel.units), 0.0, np.nan)
    assert small_model.predict(quiet, len(quiet.days) - 1)["mean"].max() < 1


def test_portable_model_matches_lightgbm(small_panel, small_model):
    x, _ = rows_for_origin(small_panel, len(small_panel.days) - 1, [1, 9, 28])
    for name in ("mean", "low", "high"):
        booster = getattr(small_model, name)
        trees = export.portable(booster)
        ours = [export.walk(trees, row) for row in x]
        np.testing.assert_allclose(ours, booster.predict(x, raw_score=True), rtol=0, atol=1e-9)
    restored = export.unpack(export.pack(small_model))
    np.testing.assert_allclose(restored.mean.predict(x), small_model.mean.predict(x))


def test_baselines_repeat_the_right_history(panel):
    t = len(panel.days) - 1
    last_week = np.nan_to_num(panel.units[0, t - 6 : t + 1])
    np.testing.assert_allclose(seasonal_naive(panel, t)[0, 7:14], last_week)
    expected = np.nanmean([panel.units[0, t + 1 - 7 * k] for k in (1, 2, 3, 4)])
    assert weekday_average(panel, t)[0, 0] == pytest.approx(expected)


def test_prophet_declines_short_histories():
    days = pd.date_range("2011-06-01", periods=90)
    assert prophet_forecast(days, np.ones(90)) is None


def test_walk_forward_folds_do_not_overlap(panel):
    origins = backtest.fold_origins(panel)
    assert len(origins) == config.BACKTEST_FOLDS
    assert set(np.diff(origins)) == {config.HORIZON}
    last_test_day = panel.days[origins[-1]].date() + timedelta(days=config.HORIZON)
    assert last_test_day == config.REPLAY_START


def test_walk_forward_runs_and_scores(small_panel):
    result = backtest.run(small_panel, with_prophet=False, folds=1)
    score = backtest.score(result.actual, result.forecast["LightGBM"])
    assert 0 < score["wape"] < 2


def test_scores_on_a_known_example():
    s = backtest.score(np.array([10.0, 0.0, 20.0, np.nan]), np.array([12.0, 0.0, 15.0, 3.0]))
    assert s["mae"] == pytest.approx(7 / 3)
    assert s["wape"] == pytest.approx(7 / 30)
    assert s["bias"] == pytest.approx(-3 / 30)
    assert s["n"] == 3
    assert s["smape"] == pytest.approx((2 * 2 / 22 + 2 * 5 / 35) / 2)  # the 0/0 day is left out


def test_conformal_factor_reaches_its_target(rng):
    actual = rng.normal(100, 20, 5000)
    mean = np.full(5000, 100.0)
    factor = uncertainty.conformal_factor(actual, mean, mean - 5, mean + 5, 0.8)
    inside = np.abs(actual - 100) <= 5 * factor
    assert inside.mean() == pytest.approx(0.8, abs=0.01)


def test_growth_exponent_separates_independent_from_correlated_errors(rng):
    independent = rng.normal(0, 1, (6, 200, 28))
    shared = np.repeat(rng.normal(0, 1, (6, 200, 1)), 28, axis=2)
    level, unit = np.ones((6, 200)), np.ones(200)
    assert uncertainty.growth_exponent(independent, level, unit) == pytest.approx(0.5, abs=0.04)
    assert uncertainty.growth_exponent(shared, level, unit) == pytest.approx(1.0, abs=0.02)


def test_committed_metrics_support_the_model_choice():
    metrics = json.loads((config.ARTIFACT_DIR / "metrics.json").read_text())
    wape = {name: m["totals"]["28"]["wape"] for name, m in metrics["models"].items()}
    assert min(wape, key=wape.get) == "LightGBM"
    assert metrics["comparison"]["Prophet"]["high"] < 0
    assert abs(metrics["interval"]["calibrated"] - 0.8) < 0.05


def test_committed_model_reproduces_the_parity_cases(panel):
    model = export.unpack((config.ARTIFACT_DIR / "model.json.gz").read_bytes())
    cases = json.loads((config.ARTIFACT_DIR / "parity.json").read_text())
    assert json.loads(gzip.decompress((config.ARTIFACT_DIR / "model.json.gz").read_bytes()))["features"] == FEATURES
    forecast = model.predict(panel, len(panel.days) - 1)
    for case in cases["models"]:
        np.testing.assert_allclose(forecast["mean"][panel.skus.index(case["sku"])], case["mean"], rtol=1e-9)


def test_limited_history_uses_the_fallback(panel):
    from stockout.pipeline import forecast_all

    model = export.unpack((config.ARTIFACT_DIR / "model.json.gz").read_bytes())
    calibration = json.loads((config.ARTIFACT_DIR / "calibration.json").read_text())
    prediction, profiles = forecast_all(panel, model, calibration)
    fallback = [p for p in profiles if p["model"] != "LightGBM"]
    assert fallback and all(p["history_days"] < training.MIN_HISTORY_LIGHTGBM for p in fallback)
    assert all("days of history" in p["reason"] for p in fallback)
    assert np.isfinite(prediction["mean"]).all()
