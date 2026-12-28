"""Paths and constants shared by every stage of the pipeline."""

from __future__ import annotations

import os
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = Path(os.getenv("STOCKOUT_RAW_DIR", ROOT / "data" / "raw"))
PROCESSED_DIR = ROOT / "data" / "processed"
ARTIFACT_DIR = ROOT / "artifacts"
SQL_DIR = ROOT / "sql"
DATABASE_PATH = Path(os.getenv("STOCKOUT_DB", ROOT / "data" / "stockout.db"))

DATASET_URL = "https://archive.ics.uci.edu/static/public/502/online+retail+ii.zip"
DATASET_NAME = "Online Retail II (UCI Machine Learning Repository, id 502)"
DATASET_LICENSE = "CC BY 4.0"

HORIZON = 28
QUANTILES = (0.1, 0.9)
SEED = 20101201

# The dataset ends on 2011-12-09. The application replays its last months one
# day at a time: models only ever see sales up to the current business date.
REPLAY_START = date(2011, 9, 11)
REPLAY_END = date(2011, 12, 9)

# Walk-forward evaluation: consecutive 28-day folds that end at REPLAY_START.
BACKTEST_FOLDS = 6

SERVICE_LEVEL = 0.95
TARGET_COVER_DAYS = 28
ABC_THRESHOLDS = (0.80, 0.95)
XYZ_THRESHOLDS = (0.5, 1.0)
OVERSTOCK_COVER_DAYS = 90
