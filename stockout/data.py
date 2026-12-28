"""Turn the raw UCI transactions into a clean daily demand panel.

Outputs (committed to the repository so nobody has to download 45 MB to run it):
  data/processed/products.csv       one row per selected product
  data/processed/daily_sales.csv.gz one row per product and day with sales
  data/processed/quality.json       what the cleaning found and removed
"""

from __future__ import annotations

import io
import json
import urllib.request
import zipfile
from dataclasses import dataclass

import numpy as np
import pandas as pd

from . import config
from .categories import categorise

RAW_COLUMNS = ["invoice", "sku", "description", "quantity", "invoice_date", "price", "customer_id", "country"]
RAW_FILE = "online_retail_II.xlsx"

# An order line this many times larger than the product's 90th-percentile line
# is a one-off wholesale order. It is capped, not dropped, and reported.
BULK_LINE_MULTIPLE = 4
BULK_LINE_FLOOR = 48


def download_raw() -> None:
    target = config.RAW_DIR / RAW_FILE
    if target.exists():
        return
    config.RAW_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {config.DATASET_NAME} ...")
    with urllib.request.urlopen(config.DATASET_URL, timeout=180) as response:
        payload = response.read()
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        archive.extractall(config.RAW_DIR)


def read_raw() -> pd.DataFrame:
    sheets = pd.read_excel(config.RAW_DIR / RAW_FILE, sheet_name=None, engine="calamine", dtype=object)
    frames = []
    for index, frame in enumerate(sheets.values()):
        frame = frame.copy()
        frame.columns = RAW_COLUMNS
        frame["sheet"] = index
        frames.append(frame)
    raw = pd.concat(frames, ignore_index=True)
    raw["invoice"] = raw["invoice"].astype(str).str.strip()
    raw["sku"] = raw["sku"].astype(str).str.strip().str.upper()
    raw["description"] = raw["description"].astype("string").str.strip()
    raw["quantity"] = pd.to_numeric(raw["quantity"], errors="coerce")
    raw["price"] = pd.to_numeric(raw["price"], errors="coerce")
    raw["invoice_date"] = pd.to_datetime(raw["invoice_date"], errors="coerce")
    return raw


@dataclass
class CleanResult:
    lines: pd.DataFrame
    quality: dict


def clean(raw: pd.DataFrame) -> CleanResult:
    """Remove rows that are not customer demand, recording every removal."""
    steps: list[dict] = []
    missing = {column: int(raw[column].isna().sum()) for column in RAW_COLUMNS}

    def keep(frame: pd.DataFrame, mask: pd.Series, name: str, why: str) -> pd.DataFrame:
        steps.append({"step": name, "rows_removed": int((~mask).sum()), "reason": why})
        return frame[mask]

    lines = raw
    # The two yearly sheets both contain 1-9 December 2010.
    first_end = raw.loc[raw["sheet"] == 0, "invoice_date"].max()
    overlap = (raw["sheet"] == 1) & (raw["invoice_date"] <= first_end)
    lines = keep(lines, ~overlap, "Overlapping sheets", "1-9 December 2010 appears in both yearly sheets")
    lines = keep(lines, lines["invoice_date"].notna() & lines["quantity"].notna(), "Unreadable rows", "Missing date or quantity")
    is_product = lines["sku"].str.fullmatch(r"\d{5}[A-Z]{0,2}")
    lines = keep(lines, is_product, "Non-product codes", "Postage, bank charges, manual adjustments and samples")
    lines = keep(lines, lines["price"] > 0, "Zero or negative price", "Stock write-offs and bad-debt adjustments, not sales")

    cancelled = lines[lines["invoice"].str.startswith("C") & (lines["quantity"] < 0)]
    sales = lines[(lines["quantity"] > 0) & ~lines["invoice"].str.startswith("C")].copy()
    steps.append({
        "step": "Cancellation lines",
        "rows_removed": int(len(lines) - len(sales)),
        "reason": "Credit notes; the matching original order is netted out below",
    })

    # Net a cancellation against the same customer's identical earlier order.
    key = ["customer_id", "sku", "quantity"]
    credit = cancelled.assign(quantity=-cancelled["quantity"]).dropna(subset=["customer_id"])
    credit = credit.sort_values("invoice_date")
    credit["n"] = credit.groupby(key).cumcount()
    sales = sales.sort_values("invoice_date", ascending=False)
    sales["n"] = sales.groupby(key, dropna=False).cumcount()
    matched = sales.merge(credit[key + ["n"]].drop_duplicates(), on=key + ["n"], how="left", indicator=True)
    netted = matched["_merge"] == "both"
    steps.append({
        "step": "Orders later cancelled in full",
        "rows_removed": int(netted.sum()),
        "reason": "Same customer, product and quantity was credited",
    })
    sales = matched.loc[~netted, RAW_COLUMNS].copy()

    typical = sales.groupby("sku")["quantity"].transform(lambda q: q.quantile(0.9))
    cap = np.maximum(typical * BULK_LINE_MULTIPLE, BULK_LINE_FLOOR)
    bulk = sales["quantity"] > cap
    steps.append({
        "step": "Bulk order lines capped",
        "rows_removed": 0,
        "rows_changed": int(bulk.sum()),
        "reason": f"One-off wholesale lines above {BULK_LINE_MULTIPLE}x the product's 90th-percentile line are capped at that level",
    })
    sales["quantity"] = np.minimum(sales["quantity"], cap).round().astype(int)
    sales["date"] = sales["invoice_date"].dt.normalize()

    quality = {
        "source": config.DATASET_NAME,
        "license": config.DATASET_LICENSE,
        "raw_rows": int(len(raw)),
        "clean_rows": int(len(sales)),
        "first_day": str(sales["date"].min().date()),
        "last_day": str(sales["date"].max().date()),
        "missing_values": missing,
        "steps": steps,
    }
    return CleanResult(sales, quality)


def select_products(sales: pd.DataFrame, as_of: pd.Timestamp, established: int = 132) -> pd.DataFrame:
    """Pick the catalogue using only what was known at the start of the replay."""
    known = sales[sales["date"] <= as_of]
    recent = known[known["date"] > as_of - pd.Timedelta(days=84)]
    stats = known.groupby("sku").agg(first_sale=("date", "min"), last_sale=("date", "max"), units=("quantity", "sum"))
    stats["recent_days"] = recent.groupby("sku")["date"].nunique()
    stats["recent_value"] = recent.assign(v=recent["quantity"] * recent["price"]).groupby("sku")["v"].sum()
    stats = stats.fillna({"recent_days": 0, "recent_value": 0})

    mature = stats[(stats["first_sale"] <= as_of - pd.Timedelta(days=400)) & (stats["recent_days"] >= 20)]
    # Half by value, half spread across the remaining range, so the catalogue
    # holds slow and unstable products as well as best-sellers.
    top = mature.nlargest(established * 2 // 3, "recent_value")
    rest = mature.drop(top.index).sample(established - len(top), random_state=config.SEED)
    # Recent launches exercise the limited-history path.
    age = (as_of - stats["first_sale"]).dt.days
    young = stats[age.between(60, 100) & (stats["recent_days"] >= 15)].nlargest(5, "recent_value")
    newest = stats[age.between(10, 45) & (stats["recent_days"] >= 5)].nlargest(3, "recent_value")
    chosen = pd.concat([top, rest, young, newest])

    names = known.dropna(subset=["description"]).groupby("sku")["description"].agg(lambda d: d.value_counts().index[0])
    chosen["name"] = names.reindex(chosen.index).str.replace(r"\s+", " ", regex=True).str.strip(" .,").str.title()
    chosen["name"] = chosen["name"].str.replace(r"'S\b", "'s", regex=True).str.replace("T-Light", "T-light")
    chosen["category"] = chosen["name"].map(categorise)
    return chosen.reset_index().rename(columns={"index": "sku"}).sort_values("sku")


def daily_panel(sales: pd.DataFrame, skus: list[str]) -> pd.DataFrame:
    chosen = sales[sales["sku"].isin(skus)].copy()
    chosen["value"] = chosen["quantity"] * chosen["price"]
    daily = chosen.groupby(["sku", "date"]).agg(
        units=("quantity", "sum"), revenue=("value", "sum"), orders=("invoice", "nunique")
    ).reset_index()
    daily["price"] = (daily["revenue"] / daily["units"]).round(4)
    daily["revenue"] = daily["revenue"].round(2)
    return daily.sort_values(["sku", "date"])


def build() -> None:
    download_raw()
    result = clean(read_raw())
    as_of = pd.Timestamp(config.REPLAY_START)
    products = select_products(result.lines, as_of)
    daily = daily_panel(result.lines, products["sku"].tolist())
    trading = result.lines["date"].drop_duplicates().sort_values()

    config.PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    products[["sku", "name", "category", "first_sale"]].to_csv(config.PROCESSED_DIR / "products.csv", index=False)
    daily.to_csv(config.PROCESSED_DIR / "daily_sales.csv.gz", index=False, date_format="%Y-%m-%d",
                 compression={"method": "gzip", "mtime": 0})
    result.quality["trading_days"] = int(len(trading))
    result.quality["selected_products"] = int(len(products))
    result.quality["selected_daily_rows"] = int(len(daily))
    (config.PROCESSED_DIR / "trading_days.csv").write_text(
        "date\n" + "\n".join(str(d.date()) for d in trading) + "\n", encoding="utf-8")
    (config.PROCESSED_DIR / "quality.json").write_text(json.dumps(result.quality, indent=2), encoding="utf-8")
    print(json.dumps(result.quality, indent=2))


def load_products() -> pd.DataFrame:
    return pd.read_csv(config.PROCESSED_DIR / "products.csv", dtype={"sku": str}, parse_dates=["first_sale"])


def load_daily() -> pd.DataFrame:
    return pd.read_csv(config.PROCESSED_DIR / "daily_sales.csv.gz", dtype={"sku": str}, parse_dates=["date"])


def load_trading_days() -> pd.DatetimeIndex:
    return pd.DatetimeIndex(pd.read_csv(config.PROCESSED_DIR / "trading_days.csv", parse_dates=["date"])["date"])


if __name__ == "__main__":
    build()
