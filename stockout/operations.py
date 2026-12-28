"""Simulated supply side.

The source data records sales only. It has no stock counts, suppliers or
purchase orders, so this module simulates them, and the application labels them
as simulated wherever they appear. Demand is always the real recorded demand.

The simulated shop follows a plain rule of thumb: once a week, if stock looks
lower than a rough multiple of recent sales, buy a rough number of weeks' worth.
Each product's multiples are drawn once, so some products are habitually bought
too late and some too heavily, which is the situation the application exists to
correct. Draws depend only on the product code, so the state on any business
date is reproducible and consistent with the day before it.
"""

from __future__ import annotations

import zlib
from dataclasses import dataclass
from datetime import timedelta

import numpy as np
import pandas as pd

from . import config
from .features import Panel, is_closed

LEDGER_START = pd.Timestamp("2010-09-12")


@dataclass(frozen=True)
class Supplier:
    id: str
    name: str
    lead_mean: float
    lead_sd: float
    categories: tuple[str, ...]


SUPPLIERS = [
    Supplier("SUP-01", "Aldermoor Textiles", 9, 1.8, ("Bags",)),
    Supplier("SUP-02", "Calder & Finch Kitchenware", 12, 2.6, ("Kitchen & Dining",)),
    Supplier("SUP-03", "Harrow Lane Imports", 20, 4.5, ("Storage & Tins", "Home Decor")),
    Supplier("SUP-04", "Kestrel Paper Works", 7, 1.4, ("Stationery & Craft", "Party & Gift Wrap")),
    Supplier("SUP-05", "Lumen & Wick", 10, 2.4, ("Candles & Lighting", "Christmas")),
    Supplier("SUP-06", "Old Forge Signs", 16, 3.6, ("Clocks & Signs",)),
    Supplier("SUP-07", "Greenhollow Supply", 13, 3.0, ("Garden & Outdoor", "Toys & Kids", "General Merchandise")),
]
SUPPLIER_FOR = {category: s for s in SUPPLIERS for category in s.categories}


def product_terms(sku: str, price: float) -> dict:
    """Pack size and minimum order: cheap items ship in larger packs."""
    rng = np.random.default_rng([config.SEED, zlib.crc32(sku.encode()), 1])
    pack = int(rng.choice([12, 24] if price < 2 else [6, 12] if price < 6 else [2, 4]))
    return {"pack_size": pack, "moq": pack * int(rng.choice([1, 2, 3]))}


def with_terms(products: pd.DataFrame, daily: pd.DataFrame) -> pd.DataFrame:
    """Add supplier terms. They use the median price before the replay starts, so they stay the same every day."""
    before = daily[pd.to_datetime(daily["date"]) <= pd.Timestamp(config.REPLAY_START)]
    price = before.groupby("sku")["price"].median()
    terms = [product_terms(sku, price[sku]) for sku in products["sku"]]
    return products.assign(moq=[t["moq"] for t in terms], pack_size=[t["pack_size"] for t in terms])


def simulate(panel: Panel, products: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Daily stock ledger and purchase orders up to the panel's last day."""
    first = int(panel.days.get_loc(LEDGER_START))
    snapshots, orders = [], []
    for row, product in enumerate(products.itertuples()):
        supplier = SUPPLIER_FOR[product.category]
        rng = np.random.default_rng([config.SEED, zlib.crc32(product.sku.encode()), 2])
        trigger, cover = rng.lognormal(0.95, 0.45), rng.uniform(18, 60)
        review_day = int(rng.integers(0, 5))
        units = np.nan_to_num(panel.units[row])
        born = max(first, int(np.isfinite(panel.units[row]).argmax()))
        opening = units[born : born + 28].mean() if born == first else max(units[born], 12) / 2
        stock = float(round(max(opening, 0.5) * rng.uniform(25, 60) / product.pack_size + 1) * product.pack_size)
        open_orders: list[dict] = []

        for t in range(born, len(panel.days)):
            day = panel.days[t]
            arrived = [o for o in open_orders if o["arrives"] <= t]
            received = sum(o["quantity"] for o in arrived)
            for order in arrived:
                order["received_on"] = day
                open_orders.remove(order)
            available = stock + received
            stock = max(available - units[t], 0.0)
            unmet = max(units[t] - available, 0.0)
            on_order = sum(o["quantity"] for o in open_orders)

            if day.weekday() == review_day and not is_closed(day.date()):
                rate = units[max(t - 27, 0) : t + 1].mean()
                # One draw per review keeps the random stream aligned between runs.
                noise = rng.normal(0, 1)
                if rate > 0 and stock + on_order <= rate * supplier.lead_mean * trigger:
                    lead = max(3, round(supplier.lead_mean + supplier.lead_sd * noise))
                    arrives = t + lead
                    while is_closed((day + timedelta(days=arrives - t)).date()):
                        arrives += 1
                    packs = np.ceil(max(rate * cover, product.moq) / product.pack_size)
                    order = {
                        "sku": product.sku, "supplier_id": supplier.id, "quantity": int(packs * product.pack_size),
                        "ordered_on": day, "expected_on": day + timedelta(days=round(supplier.lead_mean)),
                        "arrives": arrives, "received_on": pd.NaT,
                    }
                    open_orders.append(order)
                    orders.append(order)
                    on_order += order["quantity"]
            snapshots.append((product.sku, day, stock, on_order, received, unmet))

    ledger = pd.DataFrame(snapshots, columns=["sku", "date", "on_hand", "on_order", "received", "unmet_demand"])
    # A late order's true arrival is unknown to the shop; `arrives` never leaves this module.
    book = pd.DataFrame(orders).drop(columns=["arrives"])
    return ledger, book


def observed_lead_times(book: pd.DataFrame) -> pd.DataFrame:
    """Lead-time mean and spread per supplier, measured from received orders."""
    done = book.dropna(subset=["received_on"])
    days = (done["received_on"] - done["ordered_on"]).dt.days
    stats = days.groupby(done["supplier_id"]).agg(["mean", "std", "count"])
    return stats.rename(columns={"mean": "lead_time_mean", "std": "lead_time_sd", "count": "orders_received"})
