"""Tests of core/placement.js (interleaved per-reference staircases on a scrambled Sobol sequence)."""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.join(HERE, "..")
sys.path.insert(0, HERE)
MiniRacer = pytest.importorskip("py_mini_racer").MiniRacer


def ctx_with(opts=None, seed="s", start=0, retired=None):
    c = MiniRacer()
    c.eval("var module = undefined;" + open(os.path.join(KIT, "core", "placement.js")).read())
    c.eval(f"var IL = new Placement.Interleaved({json.dumps(opts or {})}, {json.dumps(seed)}, {start}, {json.dumps(retired or [])});")
    return c


def js(c, expr):
    return json.loads(c.eval(f"JSON.stringify({expr})"))


def test_sobol_matches_scipy():
    qmc = pytest.importorskip("scipy.stats.qmc")
    c = ctx_with()
    a = np.array(js(c, "Array.from({length: 256}, (_, i) => Placement.sobolInt(i).map(v => v / 4294967296))"))
    assert np.abs(a - qmc.Sobol(d=3, scramble=False).random(256)).max() == 0


def test_cycles_through_K_references():
    c = ctx_with(dict(K=7))
    ids = [js(c, "IL.next()")["id"] for _ in range(21)]
    assert ids[:7] == ids[7:14] == ids[14:21] and len(set(ids[:7])) == 7


def test_probes_stay_in_box_and_flip_at_edges():
    c = ctx_with(dict(K=50, alpha=0.6))
    flipped = 0
    for _ in range(50):
        t = js(c, "IL.next()")
        assert max(abs(v) for v in t["probe"]) <= 1 + 1e-12
        assert np.hypot(*(np.subtract(t["probe"], t["ref"]))) == pytest.approx(t["distance"])
        r = js(c, f"IL.byId.get({t['id']}).angle")
        flipped += abs(t["angle"] - r) > 1e-9
    assert flipped > 0                         # some references near an edge step the other way


def test_weighted_steps_and_retirement():
    c = ctx_with(dict(K=1, alpha=0.2, down=0.8, down_first=0.6, target_p=2 / 3))
    t = js(c, "IL.next()"); rid = t["id"]
    seq = [True, False, True, True, False]     # 3 correct, 2 wrong -> retires on the 5th
    d = [t["requested"]]
    for k, ok in enumerate(seq):
        after = js(c, f"IL.update({rid}, {str(ok).lower()}, null)")
        if k < len(seq) - 1:
            assert after["status"] == "active"
            d.append(js(c, "IL.next()")["requested"])
    assert after["status"] == "bracketed"
    assert d[1] == pytest.approx(d[0] * 0.6)              # first correct: large step down
    assert d[2] == pytest.approx(d[1] / 0.8 ** 2)         # error: up by 0.8^-2 (target 2/3)
    assert d[3] == pytest.approx(d[2] * 0.8)              # after the first error: normal step down
    assert js(c, "IL.next()")["id"] != rid                # replaced by a new reference


def test_cap():
    c = ctx_with(dict(K=1, max_trials=4))
    rid = js(c, "IL.next()")["id"]
    for k in range(4):
        after = js(c, f"IL.update({rid}, true, null)")
        js(c, "IL.next()")
    assert after["status"] == "capped" and js(c, "IL.summary()")["capped"] == 1


def test_neighbour_start():
    retired = [dict(ref=[x, y], d=0.05) for x in np.linspace(-1, 1, 4) for y in np.linspace(-1, 1, 4)]
    c = ctx_with(dict(K=5, alpha=0.5), retired=retired)
    for _ in range(5):
        t = js(c, "IL.next()")
        assert t["source"] == "neighbours" and t["requested"] == pytest.approx(0.05)


def test_sessions_continue_the_sequence():
    a = ctx_with(dict(K=10), seed="alex|c", start=0)
    b = ctx_with(dict(K=10), seed="alex|c", start=10)
    ra = {tuple(js(a, "IL.next()")["ref"]) for _ in range(10)}
    rb = {tuple(js(b, "IL.next()")["ref"]) for _ in range(10)}
    assert not ra & rb
    other = ctx_with(dict(K=10), seed="sam|c", start=0)
    assert {tuple(js(other, "IL.next()")["ref"]) for _ in range(10)} != ra    # scramble differs by subject


def test_simulated_observer_converges_near_target():
    import simulate
    trials, summary = simulate.run(1500, opts=dict(alpha=0.1), rng=np.random.default_rng(3))
    c = np.mean([t["correct"] for t in trials])
    assert 0.70 < c < 0.85                                 # the descent to each first error keeps it under the 0.85 target
    assert summary["capped"] < 0.05 * summary["n_refs"]
