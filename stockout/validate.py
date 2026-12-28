"""Checks that run on every batch of sales before anything is forecast."""

from __future__ import annotations

from datetime import date

import pandas as pd
from pydantic import BaseModel, Field, ValidationError

from .features import is_closed


class SalesRow(BaseModel):
    sku: str = Field(pattern=r"^\d{5}[A-Z]{0,2}$")
    date: date
    units: int = Field(gt=0)
    revenue: float = Field(ge=0)
    orders: int = Field(gt=0)


class Check(BaseModel):
    name: str
    passed: bool
    severity: str = "error"
    detail: str


class ValidationReport(BaseModel):
    rows_checked: int
    checks: list[Check]

    @property
    def ok(self) -> bool:
        return all(c.passed for c in self.checks if c.severity == "error")


def validate_sales(batch: pd.DataFrame, history: pd.DataFrame, products: pd.DataFrame, business_date: date) -> ValidationReport:
    checks: list[Check] = []

    def check(name: str, passed: bool, detail: str, severity: str = "error") -> None:
        checks.append(Check(name=name, passed=bool(passed), severity=severity, detail=detail))

    invalid = []
    for record in batch[["sku", "date", "units", "revenue", "orders"]].to_dict("records"):
        try:
            SalesRow(**{**record, "date": pd.Timestamp(record["date"]).date()})
        except ValidationError as error:
            invalid.append(f"{record['sku']}: {error.errors()[0]['msg']}")
    check("Row schema", not invalid, invalid[0] if invalid else f"{len(batch)} rows match the expected types and ranges")

    duplicates = int(batch.duplicated(["sku", "date"]).sum())
    check("No duplicate product-days", duplicates == 0, f"{duplicates} duplicates")
    unknown = sorted(set(batch["sku"]) - set(products["sku"]))
    check("Known products", not unknown, f"Unknown codes: {unknown[:5]}" if unknown else "Every code is in the catalogue")
    future = int((pd.to_datetime(batch["date"]) > pd.Timestamp(business_date)).sum())
    check("No future sales", future == 0, f"{future} rows dated after {business_date}")

    if is_closed(business_date):
        check("Shop closed", True, f"{business_date} is a scheduled closure; no sales expected", "warning")
    else:
        today = batch[pd.to_datetime(batch["date"]) == pd.Timestamp(business_date)]
        check("Sales received for the day", len(today) > 0, f"{len(today)} products sold on {business_date}")
        recent = history[pd.to_datetime(history["date"]) > pd.Timestamp(business_date) - pd.Timedelta(days=57)]
        daily = recent.groupby("date")["units"].sum()
        if len(daily) >= 20 and len(today):
            total, median = float(today["units"].sum()), float(daily.median())
            spread = float((daily - median).abs().median()) * 1.4826
            score = (total - median) / max(spread, 1)
            check("Volume in normal range", abs(score) < 5,
                  f"{total:.0f} units against a median of {median:.0f} ({score:+.1f} robust deviations)", "warning")
    return ValidationReport(rows_checked=len(batch), checks=checks)
