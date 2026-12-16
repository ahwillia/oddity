"""Reading session files (JSONL) written by the task. Sessions are pooled only within one stimulus set, version
and condition.

    from data import load
    headers, T = load(["data/alex/lightness60"])       # folders (every *.jsonl inside) or files
    T["ref"], T["probe"], T["correct"]                # arrays: (n, 2), (n, 2), (n,)
"""
from __future__ import annotations

import glob
import json
import os

import numpy as np


def load_session(path):
    """Returns (header dict or None, list of trial dicts). Practice trials are dropped."""
    header, trials = None, []
    with open(path) as f:
        for line in f:
            if not line.strip():
                continue
            r = json.loads(line)
            if r.get("type") == "session":
                header = r
            elif r.get("type") == "trial" and not r.get("practice", False):
                trials.append(r)
    return header, trials


def key(header):
    """(stimulus set, version, condition): data are pooled only when all three agree."""
    s = header.get("stimulus") or {}
    return s.get("name", "?"), s.get("version", "?"), header.get("condition", "?")


def expand(paths):
    out = []
    for p in paths:
        out += sorted(glob.glob(os.path.join(p, "*.jsonl"))) if os.path.isdir(p) else [p]
    return out


def load(paths):
    """Pool trials from several files or folders. Returns (headers, dict of arrays and the raw trial rows)."""
    headers, rows = [], []
    for p in expand(paths):
        h, t = load_session(p)
        if h is None:
            raise SystemExit(f"{p} has no session header")
        headers.append(h)
        for r in t:
            r = dict(r)
            r["file"] = os.path.basename(p)
            rows.append(r)
    if not rows:
        raise SystemExit("no trials found in " + ", ".join(paths))
    keys = {key(h) for h in headers}
    if len(keys) > 1:
        raise SystemExit("these files come from different stimulus sets, versions or conditions:\n  "
                         + "\n  ".join(" / ".join(k) for k in sorted(keys))
                         + "\nkeep each condition's sessions in its own folder")
    T = dict(
        ref=np.array([r["ref_xy"] for r in rows], float),
        probe=np.array([r["probe_xy"] for r in rows], float),
        correct=np.array([bool(r["correct"]) for r in rows]),
        is_catch=np.array([bool(r.get("is_catch", False)) for r in rows]),
        placement=np.array([r.get("placement", "") for r in rows]),
        rt_ms=np.array([r.get("rt_ms", np.nan) for r in rows], float),
        file=np.array([r["file"] for r in rows]),
        rows=rows,
    )
    return headers, T
