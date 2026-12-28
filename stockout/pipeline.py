"""The daily run: new sales in, reorder recommendations out.

The dataset ends in December 2011, so "today" is a replay clock. Each scheduled
run moves the business date forward one day and reveals that day's real sales to
the system for the first time. Every forecast therefore faces an outcome it had
not seen, and yesterday's forecasts can be scored today. After the last day of
data the replay starts again.
"""

from __future__ import annotations

import json
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from sqlalchemy import Connection, delete, func, insert, select

from . import config, data, database as db, export, insights, inventory, operations
from .categories import CATEGORIES
from .features import build_panel
from .models import DemandModel, weekday_average
from .training import MIN_HISTORY_LIGHTGBM, calibrated_interval, fit_final
from .validate import ValidationReport, validate_sales

RETRAIN_AFTER_DAYS = 7
KEEP_FORECAST_DAYS = 35
KEEP_RUNS = 90
SNAPSHOT_DAYS = 200


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


def _write(connection: Connection, table, rows: list[dict]) -> None:
    for start in range(0, len(rows), 5000):
        connection.execute(insert(table), rows[start : start + 5000])


class Run:
    """Collects timed steps so a report exists even when a step fails."""

    def __init__(self) -> None:
        self.steps: list[dict] = []

    @contextmanager
    def step(self, name: str):
        entry = {"name": name, "status": "failed", "seconds": 0.0, "detail": ""}
        self.steps.append(entry)
        started = time.perf_counter()
        try:
            yield entry
            entry["status"] = "success"
        except Exception as error:
            entry["detail"] = f"{type(error).__name__}: {error}"
            raise
        finally:
            entry["seconds"] = round(time.perf_counter() - started, 2)
            print(f"  [{entry['status']}] {name} ({entry['seconds']}s) {entry['detail']}", flush=True)


def next_business_date(connection: Connection) -> date:
    last = connection.execute(
        select(db.pipeline_runs.c.business_date).where(db.pipeline_runs.c.status == "success")
        .order_by(db.pipeline_runs.c.id.desc()).limit(1)).scalar()
    if last is None or last >= config.REPLAY_END:
        return config.REPLAY_START
    return last + timedelta(days=1)


def load_catalogue(connection: Connection, products: pd.DataFrame, daily: pd.DataFrame, orders: pd.DataFrame) -> pd.DataFrame:
    """Rebuild suppliers, products, sales and purchase orders as of the business date."""
    lead = operations.observed_lead_times(orders)
    _write(connection, db.suppliers, [
        {"id": s.id, "name": s.name, "lead_time_mean": float(lead.loc[s.id, "lead_time_mean"]),
         "lead_time_sd": float(lead.loc[s.id, "lead_time_sd"]), "orders_received": int(lead.loc[s.id, "orders_received"])}
        for s in operations.SUPPLIERS])
    recent = daily.sort_values("date").groupby("sku").tail(20)
    price = (recent.groupby("sku")["revenue"].sum() / recent.groupby("sku")["units"].sum()).round(2)
    products = products.assign(
        unit_price=products["sku"].map(price).clip(lower=0.01),
        supplier_id=products["category"].map(lambda c: operations.SUPPLIER_FOR[c].id))
    _write(connection, db.products, [
        {"sku": p.sku, "name": p.name, "category": p.category, "supplier_id": p.supplier_id, "unit_price": float(p.unit_price),
         "moq": int(p.moq), "pack_size": int(p.pack_size), "first_sale": p.first_sale.date()} for p in products.itertuples(index=False)])
    _write(connection, db.sales_history, [
        {"sku": s.sku, "date": s.date.date(), "units": int(s.units), "revenue": float(s.revenue), "price": float(s.price), "orders": int(s.orders)}
        for s in daily.itertuples(index=False)])
    grouped = orders.groupby(["supplier_id", "ordered_on", "expected_on", "received_on"], dropna=False, sort=True)
    headers, lines = [], []
    for number, ((supplier, ordered, expected, received), rows) in enumerate(grouped, start=1):
        identifier = f"PO-{number:05d}"
        headers.append({"id": identifier, "supplier_id": supplier, "status": "open" if pd.isna(received) else "received",
                        "ordered_on": ordered.date(), "expected_on": expected.date(),
                        "received_on": None if pd.isna(received) else received.date()})
        lines += [{"purchase_order_id": identifier, "sku": sku, "quantity": int(q)}
                  for sku, q in rows.groupby("sku")["quantity"].sum().items()]
    _write(connection, db.purchase_orders, headers)
    _write(connection, db.purchase_order_items, lines)
    return products


def _clear_derived(connection: Connection) -> None:
    for table in (db.reorder_recommendations, db.purchase_order_items, db.purchase_orders, db.inventory_snapshots,
                  db.sales_history):
        connection.execute(delete(table))


def choose_model(connection: Connection, panel, retrain: bool | None) -> tuple[DemandModel, str, str]:
    """Reuse the stored model until it is a week old, then retrain on all sales so far."""
    versions = db.model_versions
    today = panel.days[-1].date()
    stored = connection.execute(
        select(versions).where(versions.c.trained_through <= today).order_by(versions.c.trained_through.desc()).limit(1)
    ).mappings().first()
    if stored is None:
        blob = (config.ARTIFACT_DIR / "model.json.gz").read_bytes()
        info = json.loads((config.ARTIFACT_DIR / "model_info.json").read_text(encoding="utf-8"))
        info |= {"created_at": datetime.fromisoformat(info["created_at"]), "trained_through": date.fromisoformat(info["trained_through"])}
        calibration = (config.ARTIFACT_DIR / "calibration.json").read_text(encoding="utf-8")
        connection.execute(insert(versions).values(**info, calibration=calibration, artifact=blob))
        stored = {**info, "artifact": blob, "calibration": calibration}
    age = (today - stored["trained_through"]).days
    if retrain or (retrain is None and age >= RETRAIN_AFTER_DAYS):
        model, info = fit_final(panel)
        if not connection.execute(select(func.count()).select_from(versions).where(versions.c.id == info["id"])).scalar():
            connection.execute(insert(versions).values(**info, calibration=stored["calibration"], artifact=export.pack(model)))
        return model, info["id"], f"retrained on {info['training_rows']:,} rows (previous model was {age} days old)"
    return export.unpack(stored["artifact"]), stored["id"], f"{stored['id']}, {age} days old"


def forecast_all(panel, model: DemandModel, calibration: dict) -> tuple[dict[str, np.ndarray], list[dict]]:
    """Forecast every product and describe how each forecast was made."""
    t = len(panel.days) - 1
    prediction = calibrated_interval(model.predict(panel, t), calibration["interval_factor"])
    simple = weekday_average(panel, t)
    history = np.isfinite(panel.units).sum(axis=1)
    evaluated = set(calibration["evaluated_products"])
    profiles = []
    for row, sku in enumerate(panel.skus):
        days = int(history[row])
        if days >= MIN_HISTORY_LIGHTGBM:
            name = "LightGBM"
            reason = f"{days} days of history; LightGBM had the lowest walk-forward error"
        else:
            name = "Weekday average"
            reason = f"Only {days} days of history. LightGBM needs {MIN_HISTORY_LIGHTGBM} and Prophet 180, so the average of recent same weekdays is used"
            trading = (prediction["mean"][row] > 0).astype(float)
            mean = simple[row] * trading
            spread = calibration["sigma_pooled"] * max(mean.mean(), calibration["level_floor"])
            for key, value in (("mean", mean), ("low", np.maximum(mean - 0.8 * spread, 0)), ("high", mean + 1.28 * spread)):
                prediction[key][row] = value * trading
        sigma_rel = calibration["sigma_rel"].get(sku, calibration["sigma_pooled"]) if sku in evaluated else calibration["sigma_pooled"]
        level = max(float(prediction["mean"][row].mean()), calibration["level_floor"])
        profiles.append({"sku": sku, "model": name, "reason": reason, "history_days": days,
                         "total_28": float(prediction["mean"][row].sum()), "sigma_rel": sigma_rel, "sigma_day": sigma_rel * level,
                         "backtest_wape_28": calibration["wape_28"].get(sku)})
    return prediction, profiles


def recommend(products: pd.DataFrame, prediction, profiles, ledger: pd.DataFrame, orders: pd.DataFrame,
              suppliers: dict[str, dict], gamma: float, today: pd.Timestamp) -> list[dict]:
    stock = ledger[ledger["date"] == today].set_index("sku")["on_hand"]
    open_orders = orders[orders["received_on"].isna()]
    rows = []
    for row, product in enumerate(products.itertuples()):
        supplier = suppliers[product.supplier_id]
        inbound = [inventory.Inbound(float(o.quantity), max((o.expected_on - today).days, 1))
                   for o in open_orders[open_orders["sku"] == product.sku].itertuples()]
        item = inventory.Item(float(stock[product.sku]), [float(v) for v in prediction["mean"][row]], profiles[row]["sigma_day"],
                              gamma, supplier["lead_time_mean"], supplier["lead_time_sd"], int(product.moq), int(product.pack_size), inbound)
        d = inventory.decide(item)
        rows.append({
            "sku": product.sku, "status": d.status, "order_quantity": d.order_quantity, "safety_stock": d.safety_stock,
            "reorder_point": d.reorder_point, "target_level": d.target_level, "lead_time_demand": d.lead_time_demand,
            "stockout_probability": d.stockout_probability, "days_of_cover": d.days_of_cover, "expected_shortfall": d.expected_shortfall,
            "stockout_date": (today + pd.Timedelta(days=d.stockout_day)).date() if d.stockout_day else None})
    return rows


def execute(business_date: date | None = None, trigger: str = "manual", retrain: bool | None = None,
            path: Path | None = None, source: pd.DataFrame | None = None) -> dict:
    """Run every stage in one transaction. A failure is recorded and leaves the last good state in place."""
    db.migrate(path)
    engine = db.engine(path)
    run, started = Run(), _now()
    report = ValidationReport(rows_checked=0, checks=[])
    with engine.connect() as connection:
        today = business_date or next_business_date(connection)
    print(f"Pipeline for business date {today}", flush=True)
    try:
        with engine.begin() as connection:
            with run.step("Load sales") as entry:
                products, daily = data.load_products(), data.load_daily() if source is None else source
                visible = daily[pd.to_datetime(daily["date"]) <= pd.Timestamp(today)]
                known = connection.execute(select(func.max(db.sales_history.c.date))).scalar()
                fresh = visible if known is None or known >= today else visible[visible["date"] > pd.Timestamp(known)]
                entry["detail"] = f"{len(fresh):,} new rows, {len(visible):,} in total"
            with run.step("Validate data") as entry:
                report = validate_sales(fresh, visible, products, today)
                failed = [c.name for c in report.checks if not c.passed and c.severity == "error"]
                if failed:
                    raise ValueError(f"validation failed: {', '.join(failed)}")
                entry["detail"] = f"{sum(c.passed for c in report.checks)} of {len(report.checks)} checks passed"
            with run.step("Update inventory") as entry:
                price = visible.sort_values("date").groupby("sku")["price"].last()
                terms = [operations.product_terms(sku, price[sku]) for sku in products["sku"]]
                products = products.assign(moq=[t["moq"] for t in terms], pack_size=[t["pack_size"] for t in terms])
                panel = build_panel(products, visible, CATEGORIES, today)
                ledger, orders = operations.simulate(panel, products)
                _clear_derived(connection)
                connection.exec_driver_sql("PRAGMA defer_foreign_keys = ON")
                connection.execute(delete(db.products))
                connection.execute(delete(db.suppliers))
                products = load_catalogue(connection, products, visible, orders)
                recent = ledger[ledger["date"] > pd.Timestamp(today) - pd.Timedelta(days=SNAPSHOT_DAYS)]
                _write(connection, db.inventory_snapshots, [
                    {**r, "date": r["date"].date()} for r in recent.to_dict("records")])
                entry["detail"] = f"{int(orders['received_on'].isna().sum())} open order lines"
            with run.step("Select model") as entry:
                model, version, entry["detail"] = choose_model(connection, panel, retrain)
                calibration = json.loads(connection.execute(
                    select(db.model_versions.c.calibration).where(db.model_versions.c.id == version)).scalar())
            with run.step("Forecast 28 days") as entry:
                prediction, profiles = forecast_all(panel, model, calibration)
                fallback = sum(p["model"] != "LightGBM" for p in profiles)
                entry["detail"] = f"{len(profiles)} products, {fallback} on the limited-history fallback"
            with run.step("Measure uncertainty") as entry:
                entry["detail"] = (f"{calibration['family'].title()} lead-time demand, sigma grows as days^{calibration['gamma']:.2f}, "
                                   f"interval factor {calibration['interval_factor']:.2f}")
            with run.step("Safety stock, reorder points and quantities") as entry:
                suppliers = {r["id"]: dict(r) for r in connection.execute(select(db.suppliers)).mappings()}
                rows = recommend(products, prediction, profiles, ledger, orders, suppliers, calibration["gamma"], pd.Timestamp(today))
                counts = pd.Series([r["status"] for r in rows]).value_counts().to_dict()
                entry["detail"] = ", ".join(f"{v} {k}" for k, v in counts.items())
            with run.step("Refresh analytics") as entry:
                documents = insights.compute(panel, products, CATEGORIES)
                documents["metrics"] = json.loads((config.ARTIFACT_DIR / "metrics.json").read_text(encoding="utf-8"))
                connection.execute(delete(db.insights))
                _write(connection, db.insights, [{"key": k, "computed_at": _now(), "payload": json.dumps(v)} for k, v in documents.items()])
                entry["detail"] = f"{len(documents)} documents"
            with run.step("Save results") as entry:
                runs = db.pipeline_runs
                # A new pass over the replay starts with a clean forecast record.
                restarted = connection.execute(select(func.max(runs.c.business_date))).scalar()
                if restarted and restarted >= today:
                    connection.execute(delete(db.forecasts))
                    connection.execute(delete(db.forecast_profiles))
                run_id = connection.execute(insert(runs).values(
                    started_at=started, business_date=today, trigger=trigger, status="success", model_version_id=version,
                    steps="[]", validation=report.model_dump_json())).inserted_primary_key[0]
                target = [today + timedelta(days=h + 1) for h in range(config.HORIZON)]
                _write(connection, db.forecasts, [
                    {"run_id": run_id, "sku": sku, "target_date": target[h], "horizon": h + 1,
                     **{k: round(float(prediction[k][row, h]), 4) for k in ("mean", "low", "high")}}
                    for row, sku in enumerate(panel.skus) for h in range(config.HORIZON)])
                _write(connection, db.forecast_profiles, [{"run_id": run_id, **p} for p in profiles])
                _write(connection, db.reorder_recommendations, [{"id": f"R{run_id}-{r['sku']}", "run_id": run_id, **r} for r in rows])
                prune(connection, run_id, today)
                entry["detail"] = f"run {run_id}, {len(panel.skus) * config.HORIZON:,} forecast rows"
            connection.execute(runs.update().where(runs.c.id == run_id).values(steps=json.dumps(run.steps), finished_at=_now()))
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
            connection.exec_driver_sql("VACUUM")
        return {"status": "success", "run_id": run_id, "business_date": str(today), "steps": run.steps, "validation": report.model_dump()}
    except Exception as error:
        with engine.begin() as connection:
            run_id = connection.execute(insert(db.pipeline_runs).values(
                started_at=started, finished_at=_now(), business_date=today, trigger=trigger, status="failed",
                steps=json.dumps(run.steps), validation=report.model_dump_json(), message=str(error)[:500])).inserted_primary_key[0]
        return {"status": "failed", "run_id": run_id, "business_date": str(today), "steps": run.steps,
                "validation": report.model_dump(), "message": str(error)}
    finally:
        engine.dispose()


def prune(connection: Connection, run_id: int, today: date) -> None:
    """Bound the size of the published file."""
    runs = db.pipeline_runs
    old = select(runs.c.id).where(runs.c.business_date < today - timedelta(days=KEEP_FORECAST_DAYS))
    connection.execute(delete(db.forecasts).where(db.forecasts.c.run_id.in_(old)))
    connection.execute(delete(db.forecast_profiles).where(db.forecast_profiles.c.run_id.in_(old)))
    connection.execute(delete(runs).where(runs.c.id <= run_id - KEEP_RUNS, runs.c.id.not_in(select(db.forecasts.c.run_id))))
    connection.execute(delete(db.model_versions).where(
        db.model_versions.c.id.not_in(select(runs.c.model_version_id).where(runs.c.model_version_id.is_not(None)))))
