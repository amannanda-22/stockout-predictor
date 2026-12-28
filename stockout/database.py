"""Relational schema for everything the pipeline produces.

SQLite is the store of record: the daily pipeline rebuilds it and publishes the
file, and the API reads that file. Human decisions (approvals, purchase-order
drafts) live in a separate database so a rebuild can never erase them; see
netlify/database/migrations.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import (
    CheckConstraint, Column, Date, DateTime, Engine, Float, ForeignKey, Index, Integer, LargeBinary, MetaData,
    String, Table, Text, create_engine, event,
)

from . import config

metadata = MetaData(naming_convention={
    "ix": "ix_%(table_name)s_%(column_0_name)s", "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s", "fk": "fk_%(table_name)s_%(column_0_name)s",
    "pk": "pk_%(table_name)s",
})



suppliers = Table(
    "suppliers", metadata,
    Column("id", String, primary_key=True),
    Column("name", String, nullable=False, unique=True),
    Column("lead_time_mean", Float, nullable=False),
    Column("lead_time_sd", Float, nullable=False),
    Column("orders_received", Integer, nullable=False),
    Column("is_simulated", Integer, nullable=False, server_default="1"),
    CheckConstraint("lead_time_mean > 0 AND lead_time_sd >= 0", name="lead_time"),
)

products = Table(
    "products", metadata,
    Column("sku", String, primary_key=True),
    Column("name", String, nullable=False),
    Column("category", String, nullable=False, index=True),
    Column("supplier_id", String, ForeignKey("suppliers.id"), nullable=False, index=True),
    Column("unit_price", Float, nullable=False),
    Column("moq", Integer, nullable=False),
    Column("pack_size", Integer, nullable=False),
    Column("first_sale", Date, nullable=False),
    CheckConstraint("unit_price > 0", name="price"),
    CheckConstraint("pack_size > 0 AND moq >= pack_size", name="pack"),
)

sales_history = Table(
    "sales_history", metadata,
    Column("sku", String, ForeignKey("products.sku"), primary_key=True),
    Column("date", Date, primary_key=True),
    Column("units", Integer, nullable=False),
    Column("revenue", Float, nullable=False),
    Column("price", Float, nullable=False),
    Column("orders", Integer, nullable=False),
    CheckConstraint("units > 0 AND revenue >= 0", name="positive"),
    Index("ix_sales_history_date", "date"),
)

inventory_snapshots = Table(
    "inventory_snapshots", metadata,
    Column("sku", String, ForeignKey("products.sku"), primary_key=True),
    Column("date", Date, primary_key=True),
    Column("on_hand", Float, nullable=False),
    Column("on_order", Float, nullable=False),
    Column("received", Float, nullable=False),
    Column("unmet_demand", Float, nullable=False),
    CheckConstraint("on_hand >= 0 AND on_order >= 0", name="non_negative"),
    Index("ix_inventory_snapshots_date", "date"),
)

purchase_orders = Table(
    "purchase_orders", metadata,
    Column("id", String, primary_key=True),
    Column("supplier_id", String, ForeignKey("suppliers.id"), nullable=False, index=True),
    Column("status", String, nullable=False),
    Column("ordered_on", Date, nullable=False),
    Column("expected_on", Date, nullable=False),
    Column("received_on", Date),
    CheckConstraint("status IN ('open', 'received')", name="status"),
)

purchase_order_items = Table(
    "purchase_order_items", metadata,
    Column("purchase_order_id", String, ForeignKey("purchase_orders.id"), primary_key=True),
    Column("sku", String, ForeignKey("products.sku"), primary_key=True),
    Column("quantity", Integer, nullable=False),
    CheckConstraint("quantity > 0", name="quantity"),
    Index("ix_purchase_order_items_sku", "sku"),
)

model_versions = Table(
    "model_versions", metadata,
    Column("id", String, primary_key=True),
    Column("algorithm", String, nullable=False),
    Column("created_at", DateTime, nullable=False),
    Column("trained_through", Date, nullable=False),
    Column("training_rows", Integer, nullable=False),
    Column("calibration", Text, nullable=False),
    Column("artifact", LargeBinary, nullable=False),
)

pipeline_runs = Table(
    "pipeline_runs", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("started_at", DateTime, nullable=False),
    Column("finished_at", DateTime),
    Column("business_date", Date, nullable=False, index=True),
    Column("trigger", String, nullable=False),
    Column("status", String, nullable=False),
    Column("model_version_id", String, ForeignKey("model_versions.id")),
    Column("steps", Text, nullable=False),
    Column("validation", Text, nullable=False),
    Column("message", Text),
    CheckConstraint("status IN ('success', 'failed')", name="status"),
)

forecasts = Table(
    "forecasts", metadata,
    Column("run_id", Integer, ForeignKey("pipeline_runs.id"), primary_key=True),
    Column("sku", String, ForeignKey("products.sku"), primary_key=True),
    Column("target_date", Date, primary_key=True),
    Column("horizon", Integer, nullable=False),
    Column("mean", Float, nullable=False),
    Column("low", Float, nullable=False),
    Column("high", Float, nullable=False),
    CheckConstraint("mean >= 0 AND low <= mean AND high >= mean", name="interval"),
    Index("ix_forecasts_sku_target", "sku", "target_date"),
)

forecast_profiles = Table(
    "forecast_profiles", metadata,
    Column("run_id", Integer, ForeignKey("pipeline_runs.id"), primary_key=True),
    Column("sku", String, ForeignKey("products.sku"), primary_key=True),
    Column("model", String, nullable=False),
    Column("reason", Text, nullable=False),
    Column("history_days", Integer, nullable=False),
    Column("total_28", Float, nullable=False),
    Column("sigma_rel", Float, nullable=False),
    Column("sigma_day", Float, nullable=False),
    Column("backtest_wape_28", Float),
)

reorder_recommendations = Table(
    "reorder_recommendations", metadata,
    Column("id", String, primary_key=True),
    Column("run_id", Integer, ForeignKey("pipeline_runs.id"), nullable=False, index=True),
    Column("sku", String, ForeignKey("products.sku"), nullable=False, index=True),
    Column("status", String, nullable=False),
    Column("order_quantity", Integer, nullable=False),
    Column("safety_stock", Float, nullable=False),
    Column("reorder_point", Float, nullable=False),
    Column("target_level", Float, nullable=False),
    Column("lead_time_demand", Float, nullable=False),
    Column("stockout_probability", Float, nullable=False),
    Column("stockout_date", Date),
    Column("days_of_cover", Float),
    Column("expected_shortfall", Float, nullable=False),
    CheckConstraint("status IN ('critical', 'reorder', 'watch', 'healthy')", name="status"),
    CheckConstraint("order_quantity >= 0", name="quantity"),
    CheckConstraint("stockout_probability BETWEEN 0 AND 1", name="probability"),
)

insights = Table(
    "insights", metadata,
    Column("key", String, primary_key=True),
    Column("computed_at", DateTime, nullable=False),
    Column("payload", Text, nullable=False),
)


def engine(path: Path | None = None) -> Engine:
    target = path or config.DATABASE_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    created = create_engine(f"sqlite:///{target.as_posix()}")

    @event.listens_for(created, "connect")
    def _enforce_foreign_keys(connection: sqlite3.Connection, _record) -> None:
        connection.execute("PRAGMA foreign_keys = ON")

    return created


def migrate(path: Path | None = None) -> None:
    """Bring the database to the latest schema version."""
    target = path or config.DATABASE_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    settings = Config()
    settings.set_main_option("script_location", str(config.ROOT / "migrations"))
    settings.attributes["database_path"] = target
    command.upgrade(settings, "head")


def named_query(name: str) -> str:
    return (config.SQL_DIR / f"{name}.sql").read_text(encoding="utf-8")
