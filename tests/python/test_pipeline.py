import json
import sqlite3
from datetime import date

import pandas as pd
import pytest
from sqlalchemy.exc import IntegrityError

from stockout import config, database as db, operations, pipeline
from stockout.categories import CATEGORIES
from stockout.features import build_panel

QUERIES = {p.stem: p.read_text(encoding="utf-8") for p in config.SQL_DIR.glob("*.sql")}
PARAMETERS = {
    "abc_segmentation": {"first_threshold": 0.8, "second_threshold": 0.95},
    "xyz_segmentation": {"first_threshold": 0.5, "second_threshold": 1.0},
}


@pytest.fixture
def connection(database):
    found = sqlite3.connect(database)
    found.row_factory = sqlite3.Row
    yield found
    found.close()


def ask(connection, name, **parameters):
    values = {"business_date": "2011-09-12", **PARAMETERS.get(name, {}), **parameters}
    return [dict(r) for r in connection.execute(QUERIES[name], values)]


def test_runs_are_recorded_with_steps(connection):
    runs = connection.execute("SELECT * FROM pipeline_runs ORDER BY id").fetchall()
    assert [r["business_date"] for r in runs] == ["2011-09-11", "2011-09-12"]
    assert all(r["status"] == "success" and r["finished_at"] for r in runs)
    assert len(json.loads(runs[-1]["steps"])) == 9


def test_every_product_has_a_forecast_and_a_recommendation(connection):
    count = lambda sql: connection.execute(sql).fetchone()[0]
    assert count("SELECT COUNT(*) FROM forecasts WHERE run_id = 2") == 140 * 28
    assert count("SELECT COUNT(*) FROM reorder_recommendations") == 140
    assert count("SELECT MIN(target_date) FROM forecasts WHERE run_id = 2") == "2011-09-13"
    assert count("SELECT MAX(date) FROM sales_history") <= "2011-09-12"
    assert not connection.execute("PRAGMA foreign_key_check").fetchall()


def test_yesterdays_forecast_can_be_scored(connection):
    rows = connection.execute("""
        SELECT f.mean, COALESCE(s.units, 0) AS units FROM forecasts f
        LEFT JOIN sales_history s ON s.sku = f.sku AND s.date = f.target_date
        WHERE f.run_id = 1 AND f.target_date = '2011-09-12'""").fetchall()
    assert len(rows) == 140 and sum(r["units"] for r in rows) > 0


def test_failed_run_keeps_the_last_good_state(database, daily, tmp_path):
    import shutil

    path = tmp_path / "copy.db"
    shutil.copy(database, path)
    broken = daily.copy()
    broken["units"] = broken["units"].where(broken["date"] != "2011-09-13", -5)
    result = pipeline.execute(date(2011, 9, 13), path=path, source=broken)
    assert result["status"] == "failed" and "Row schema" in result["message"]
    check = sqlite3.connect(path)
    assert check.execute("SELECT status FROM pipeline_runs ORDER BY id DESC LIMIT 1").fetchone()[0] == "failed"
    assert check.execute("SELECT MAX(date) FROM sales_history").fetchone()[0] == "2011-09-12"
    assert check.execute("SELECT COUNT(*) FROM reorder_recommendations").fetchone()[0] == 140
    check.close()


def test_replay_advances_a_day_and_wraps(database):
    engine = db.engine(database)
    with engine.connect() as c:
        assert pipeline.next_business_date(c) == date(2011, 9, 13)
    engine.dispose()


def test_supplier_terms_do_not_change_during_the_replay(products, daily):
    first, last = (operations.with_terms(products, daily[daily["date"] <= day]) for day in ("2011-09-11", "2011-12-09"))
    pd.testing.assert_frame_equal(first, last)


def test_simulated_stock_is_consistent_between_days(products, daily):
    some = operations.with_terms(products.iloc[:10], daily)
    mine = daily[daily["sku"].isin(some["sku"])]
    ledgers = [operations.simulate(build_panel(some, mine, CATEGORIES, d), some)[0] for d in ("2011-09-11", "2011-09-20")]
    shared = ledgers[1][ledgers[1]["date"] <= "2011-09-11"].reset_index(drop=True)
    pd.testing.assert_frame_equal(ledgers[0].sort_values(["sku", "date"]).reset_index(drop=True),
                                  shared.sort_values(["sku", "date"]).reset_index(drop=True))


@pytest.mark.parametrize("name", sorted(QUERIES))
def test_sql_query_returns_rows(connection, name):
    assert ask(connection, name)


def test_abc_classes_follow_the_cumulative_share(connection):
    rows = ask(connection, "abc_segmentation")
    assert len(rows) == 140
    assert rows[-1]["cumulative_share"] == pytest.approx(1)
    for r in rows:
        before = r["cumulative_share"] - r["share"]
        assert r["abc"] == ("A" if before < 0.8 else "B" if before < 0.95 else "C")
    assert sum(r["share"] for r in rows if r["abc"] == "A") >= 0.8


def test_abc_thresholds_are_configurable(connection):
    count = lambda t: sum(r["abc"] == "A" for r in ask(connection, "abc_segmentation", first_threshold=t))
    assert count(0.5) < count(0.8)


def test_xyz_matches_pandas(connection, daily):
    rows = {r["sku"]: r for r in ask(connection, "xyz_segmentation")}
    sku = "85123A" if "85123A" in rows else next(iter(rows))
    series = daily[(daily["sku"] == sku) & (daily["date"] <= "2011-09-12")].set_index("date")["units"]
    full = series.reindex(pd.date_range(end="2011-09-12", periods=182), fill_value=0)
    weekly = full.to_numpy().reshape(26, 7).sum(axis=1)
    cv = weekly.std() / weekly.mean()
    assert rows[sku]["cv"] == pytest.approx(cv)
    assert rows[sku]["xyz"] == ("X" if cv < 0.5 else "Y" if cv < 1 else "Z")


def test_constraints_reject_bad_rows(database):
    engine = db.engine(database)
    with pytest.raises(IntegrityError), engine.begin() as c:
        c.execute(db.sales_history.insert().values(sku="NOPE", date=date(2011, 1, 1), units=1, revenue=1, price=1, orders=1))
    engine.dispose()
