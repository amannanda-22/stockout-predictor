import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from stockout import config, data  # noqa: E402
from stockout.categories import CATEGORIES  # noqa: E402
from stockout.features import build_panel  # noqa: E402


@pytest.fixture(scope="session")
def products():
    return data.load_products()


@pytest.fixture(scope="session")
def daily():
    return data.load_daily()


@pytest.fixture(scope="session")
def panel(products, daily):
    return build_panel(products, daily, CATEGORIES, config.REPLAY_START)


@pytest.fixture(scope="session")
def small_panel(products, daily):
    """Twelve products: enough to train a throwaway model in a second or two."""
    some = products.iloc[::12].reset_index(drop=True)
    return build_panel(some, daily[daily["sku"].isin(some["sku"])], CATEGORIES, config.REPLAY_START)


@pytest.fixture(scope="session")
def database(tmp_path_factory):
    """A real database after two consecutive pipeline runs."""
    from stockout import pipeline

    path = tmp_path_factory.mktemp("db") / "test.db"
    for day in ("2011-09-11", "2011-09-12"):
        result = pipeline.execute(pd.Timestamp(day).date(), "seed", path=path)
        assert result["status"] == "success", result
    return path


@pytest.fixture
def rng():
    return np.random.default_rng(0)
