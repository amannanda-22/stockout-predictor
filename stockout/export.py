"""Portable form of the LightGBM model.

The API runs on Netlify Functions, which has no Python. Boosted trees are only
comparisons and additions, so each tree is flattened into plain arrays that
server/lib/trees.ts can walk. The parity test holds the two to 1e-9.
"""

from __future__ import annotations

import gzip
import json

import lightgbm as lgb
import numpy as np

from .features import FEATURES
from .models import DemandModel


def _flatten(tree: dict) -> dict:
    feature, threshold, default_left, left, right, value = [], [], [], [], [], []

    def visit(node: dict) -> int:
        if "leaf_value" in node:
            value.append(node["leaf_value"])
            return -len(value)
        index = len(feature)
        feature.append(node["split_feature"])
        if node["decision_type"] == "==":
            threshold.append([int(c) for c in str(node["threshold"]).split("||")])
        else:
            threshold.append(float(node["threshold"]))
        # 2: missing goes left. 1: missing goes right. 0: missing is read as zero.
        default_left.append(0 if node["missing_type"] == "None" else 2 if node["default_left"] else 1)
        left.append(0)
        right.append(0)
        left[index] = visit(node["left_child"])
        right[index] = visit(node["right_child"])
        return index

    visit(tree["tree_structure"])
    return {"f": feature, "t": threshold, "m": default_left, "l": left, "r": right, "v": value}


def portable(booster: lgb.Booster) -> list[dict]:
    return [_flatten(tree) for tree in booster.dump_model()["tree_info"]]


def pack(model: DemandModel) -> bytes:
    payload = {
        "features": FEATURES,
        "mean": portable(model.mean), "low": portable(model.low), "high": portable(model.high),
        "text": {name: getattr(model, name).model_to_string() for name in ("mean", "low", "high")},
    }
    return gzip.compress(json.dumps(payload, separators=(",", ":")).encode(), 9, mtime=0)


def unpack(blob: bytes) -> DemandModel:
    text = json.loads(gzip.decompress(blob))["text"]
    return DemandModel(*(lgb.Booster(model_str=text[name]) for name in ("mean", "low", "high")))


def walk(trees: list[dict], row: np.ndarray) -> float:
    """Reference implementation of the portable walk, used by the tests."""
    total = 0.0
    for tree in trees:
        node = 0 if tree["f"] else -1
        while node >= 0:
            x, cut, missing = row[tree["f"][node]], tree["t"][node], tree["m"][node]
            if isinstance(cut, list):
                go_left = np.isfinite(x) and int(x) in cut
            elif np.isnan(x):
                go_left = missing == 2 or (missing == 0 and 0.0 <= cut)
            else:
                go_left = x <= cut
            node = tree["l"][node] if go_left else tree["r"][node]
        total += tree["v"][-node - 1]
    return total
