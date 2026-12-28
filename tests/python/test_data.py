import json

import pandas as pd

from stockout import config
from stockout.categories import CATEGORIES, categorise
from stockout.data import clean
from stockout.features import is_closed
from stockout.validate import validate_sales


def raw(*rows):
    columns = ["invoice", "sku", "description", "quantity", "invoice_date", "price", "customer_id", "country", "sheet"]
    frame = pd.DataFrame(rows, columns=columns)
    frame["invoice_date"] = pd.to_datetime(frame["invoice_date"])
    return frame


def test_cleaning_keeps_only_customer_demand():
    result = clean(raw(
        ("1", "85123A", "HEART", 6, "2010-01-04 10:00", 2.5, 1.0, "UK", 0),
        ("2", "85123A", "HEART", 12, "2010-01-05 10:00", 2.5, 2.0, "UK", 0),
        ("C3", "85123A", "HEART", -12, "2010-01-06 10:00", 2.5, 2.0, "UK", 0),  # credits invoice 2
        ("4", "POST", "POSTAGE", 1, "2010-01-06 10:00", 18.0, 1.0, "UK", 0),
        ("5", "85123A", "damaged", 40, "2010-01-06 10:00", 0.0, None, "UK", 0),
        ("6", "85123A", "HEART", 3, "2010-01-05 09:00", 2.5, 3.0, "UK", 1),  # second sheet repeats this day
    ))
    assert result.lines["invoice"].tolist() == ["1"]
    removed = {s["step"]: s["rows_removed"] for s in result.quality["steps"]}
    assert removed["Overlapping sheets"] == 1
    assert removed["Non-product codes"] == 1
    assert removed["Zero or negative price"] == 1
    assert removed["Orders later cancelled in full"] == 1


def test_bulk_orders_are_capped_not_dropped():
    rows = [(str(i), "22423", "CAKE STAND", 2, f"2010-02-{i % 27 + 1:02d}", 12.0, float(i), "UK", 0) for i in range(1, 40)]
    rows.append(("99", "22423", "CAKE STAND", 5000, "2010-03-01", 12.0, 500.0, "UK", 0))
    result = clean(raw(*rows))
    assert len(result.lines) == 40
    assert result.lines["quantity"].max() == 48


def test_processed_panel_is_consistent(products, daily):
    assert not daily.duplicated(["sku", "date"]).any()
    assert (daily["units"] > 0).all()
    assert set(daily["sku"]) == set(products["sku"])
    assert set(products["category"]) <= set(CATEGORIES)
    assert products["name"].notna().all()


def test_trading_calendar_matches_the_data(daily):
    trading = set(pd.read_csv(config.PROCESSED_DIR / "trading_days.csv")["date"])
    days = pd.date_range("2009-12-01", "2011-12-09")
    wrong = [str(d.date()) for d in days if is_closed(d.date()) == (str(d.date()) in trading)]
    assert wrong == ["2009-12-05"]  # one exceptional Saturday


def test_categories_use_the_first_matching_rule():
    assert categorise("Jumbo Bag 50's Christmas") == "Christmas"
    assert categorise("Lunch Bag Red Retrospot") == "Bags"
    assert categorise("Set Of 3 Regency Cake Tins") == "Kitchen & Dining"
    assert categorise("Zzz") == "General Merchandise"


def batch(products, **change):
    row = {"sku": products["sku"].iloc[0], "date": "2011-09-12", "units": 4, "revenue": 9.0, "orders": 1}
    return pd.DataFrame([{**row, **change}])


def test_validation_accepts_good_rows_and_names_bad_ones(products, daily):
    day = pd.Timestamp("2011-09-12").date()
    history = daily[daily["date"] <= "2011-09-12"]
    assert validate_sales(batch(products), history, products, day).ok

    for change, failing in (
        ({"units": -3}, "Row schema"), ({"sku": "99999Z"}, "Known products"), ({"date": "2011-09-20"}, "No future sales"),
    ):
        report = validate_sales(batch(products, **change), history, products, day)
        assert not report.ok
        assert failing in [c.name for c in report.checks if not c.passed]


def test_quality_report_accounts_for_rows():
    quality = json.loads((config.PROCESSED_DIR / "quality.json").read_text())
    removed = sum(s["rows_removed"] for s in quality["steps"])
    assert quality["raw_rows"] - removed == quality["clean_rows"]
