"""Simulate sessions of the interleaved placement (core/placement.js, run as JavaScript) with a simulated observer.

    python python/simulate.py                          # 2,000 trials, prints how the placement behaves
    python python/simulate.py --trials 6000 --out sim  # also writes sim/sim.jsonl in the task's trial format

Reports where the trials land: the observer's true proportion correct on each placed trial (the informative range
is roughly 0.45-0.85), how many trials each reference took, and how many references bracketed their threshold or
hit the trial cap. Catch and practice trials are not simulated.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.join(HERE, "..")
sys.path.insert(0, HERE)
import observers  # noqa: E402


def placement(opts=None, seed="sim", start=0):
    from py_mini_racer import MiniRacer
    ctx = MiniRacer()
    ctx.eval("var module = undefined;" + open(os.path.join(KIT, "core", "placement.js")).read())
    ctx.eval(f"var IL = new Placement.Interleaved({json.dumps(opts or {})}, {json.dumps(seed)}, {start});")
    return ctx


def run(n_trials, obs=observers.VARYING, opts=None, seed="sim", rng=None):
    rng = rng or np.random.default_rng(0)
    ctx = placement(opts, seed)
    trials = []
    for t in range(n_trials):
        tr = json.loads(ctx.eval("JSON.stringify(IL.next())"))
        p = float(observers.p_correct(tr["ref"], tr["probe"], obs))
        correct = bool(rng.random() < p)
        after = json.loads(ctx.eval(f"JSON.stringify(IL.update({tr['id']}, {str(correct).lower()}, {json.dumps(tr)}))"))
        tr.update(p_true=p, correct=correct, status_after=after["status"] if after else None, trial=t + 1)
        trials.append(tr)
    return trials, json.loads(ctx.eval("JSON.stringify(IL.summary())"))


def report(trials, summary):
    p = np.array([t["p_true"] for t in trials])
    c = np.array([t["correct"] for t in trials])
    print(f"{len(trials)} trials, {c.mean():.3f} correct (target 0.667)")
    print("true P(correct) of placed trials: "
          f"< 0.45: {100 * (p < 0.45).mean():.0f}%,  0.45-0.85: {100 * ((p >= 0.45) & (p <= 0.85)).mean():.0f}%,  "
          f"> 0.85: {100 * (p > 0.85).mean():.0f}%;  median {np.median(p):.2f}")
    ids = {}
    for t in trials:
        ids.setdefault(t["id"], []).append(t)
    done = [v for v in ids.values() if v[-1]["status_after"] in ("bracketed", "capped")]
    n = np.array([len(v) for v in done])
    print(f"references: {len(ids)} used, {summary['bracketed']} bracketed, {summary['capped']} capped; "
          f"trials per finished reference: median {np.median(n):.0f}, mean {n.mean():.1f}")
    for src in ("alpha", "neighbours"):
        sel = [t for t in trials if t["source"] == src and t["n"] == 1]
        if sel:
            q = np.array([t["p_true"] for t in sel])
            print(f"  first trial of references started from {src}: {len(sel)}, true P(correct) median {np.median(q):.2f}, "
                  f"in 0.45-0.85: {100 * ((q >= 0.45) & (q <= 0.85)).mean():.0f}%")
    # in thirds of the session
    for k, part in enumerate(np.array_split(p, 3)):
        print(f"  part {k + 1}/3: in 0.45-0.85: {100 * ((part >= 0.45) & (part <= 0.85)).mean():.0f}%, "
              f"> 0.85: {100 * (part > 0.85).mean():.0f}%")


def write_jsonl(trials, path, obs):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    head = dict(type="session", subject="sim", session="1", condition="simulated", simulated_observer=obs,
                stimulus=dict(name="simulated", version="simulated", axes=["x", "y"]))
    with open(path, "w") as f:
        f.write(json.dumps(head) + "\n")
        for t in trials:
            f.write(json.dumps(dict(type="trial", subject="sim", session="1", trial=t["trial"], practice=False,
                                    ref_xy=t["ref"], probe_xy=t["probe"], correct=t["correct"], is_catch=False,
                                    placement="interleaved", ref_id=t["id"], p_true=t["p_true"])) + "\n")
    print("wrote", path)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--trials", type=int, default=2000)
    ap.add_argument("--alpha", type=float, default=None, help="starting distance (default: placement.js)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--out", default=None, help="folder for sim.jsonl")
    a = ap.parse_args()
    opts = {} if a.alpha is None else dict(alpha=a.alpha)
    trials, summary = run(a.trials, opts=opts, seed=f"sim{a.seed}", rng=np.random.default_rng(a.seed))
    report(trials, summary)
    if a.out:
        write_jsonl(trials, os.path.join(a.out, "sim.jsonl"), observers.VARYING)


if __name__ == "__main__":
    main()
