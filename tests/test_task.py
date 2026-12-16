"""Tests of core/task.js with a small made-up stimulus set (no browser needed).

    python -m pytest tests
"""
from __future__ import annotations

import json

import numpy as np
import pytest

from jsenv import context, js

# A stimulus set that records how it is called: 4 x 4 images whose luminance encodes the point.
TOY = """
window.CALLS = [];
window.STIMULUS = {
  name: "toy", version: "toy-1", size: 4, axes: ["u", "v"],
  config: { n_practice: 3, interleaved: { K: 5, alpha: 0.2 }, aperture: "square" },
  options: [{ id: "mode", choices: [["a", "A"], ["b", "B"]], value: "a" },
            { id: "level", choices: [[1, "one"], [2, "two"]], value: 2 }],
  trial: (opt, rng) => ({ seed: rng.randint(1000), mode: opt.mode }),
  image(xy, k, context, opt) {
    window.CALLS.push({ xy, k, context, opt: Object.assign({}, opt) });
    return { lum: new Float64Array(16).fill((xy[0] + 1) / 2), log: { k } };
  },
  describe: xy => ({ sum: xy[0] + xy[1] }),
};
"""


def toy(over=None):
    return context(stimulus_js=TOY, over=over)


def test_settings_merge_core_set_and_overrides():
    c = toy(dict(config=dict(n_trials=7, interleaved=dict(K=9)), options=dict(mode="b")))
    C = js(c, "Task.config")
    assert C["n_trials"] == 7 and C["n_practice"] == 3 and C["view_ms"] == 1000         # override, set, core
    assert C["interleaved"]["K"] == 9 and C["interleaved"]["alpha"] == 0.2 and C["interleaved"]["down"] == 0.8
    assert js(c, "Task.options") == dict(mode="b", level=2)
    assert js(c, "Task.condition()") == "mode=b | level=2"
    assert js(c, "window.CORE_CONFIG.n_trials") == 400                                    # the defaults are untouched


def test_options_from_a_url_keep_their_type_and_are_checked():
    c = toy(dict(options=dict(level="1")))          # URL parameters are strings
    assert js(c, "Task.options.level") == 1
    with pytest.raises(Exception, match="no choice"):
        toy(dict(options=dict(mode="zzz")))


def test_a_set_missing_a_required_field_is_refused():
    with pytest.raises(Exception, match='does not define "image"'):
        context(stimulus_js='window.STIMULUS = { name: "x", version: "1", size: 4 };')


def test_trial_two_references_and_one_odd_image():
    c = toy()
    c.eval('Task.startPlacement("s1"); CALLS.length = 0;')
    for _ in range(40):
        tr = js(c, "(() => { CALLS.length = 0; const t = Task.planTrial(false); "
                   "return { t: { ref: t.ref, probe: t.probe, odd: t.odd, context: t.context, distance: t.distance, "
                   "placement: t.placement }, calls: CALLS }; })()")
        t, calls = tr["t"], tr["calls"]
        assert [k["k"] for k in calls] == [0, 1, 2]
        for k, call in enumerate(calls):
            assert call["xy"] == (t["probe"] if k + 1 == t["odd"] else t["ref"])
            assert call["context"] == t["context"] and call["opt"] == dict(mode="a", level=2)
        assert np.hypot(*(np.array(t["probe"]) - t["ref"])) == pytest.approx(t["distance"])
        assert np.abs(t["probe"]).max() <= 1 + 1e-9 and t["placement"] in ("interleaved", "catch")


def test_practice_and_catch_get_the_full_step():
    c = toy(dict(config=dict(catch_rate=1.0)))
    c.eval('Task.startPlacement("s1");')
    out = js(c, "Array.from({ length: 300 }, (_, i) => { const t = Task.planTrial(i % 2 === 0); "
                "return { kind: t.placement, requested: t.requested, distance: t.distance, ref: t.ref, probe: t.probe }; })")
    assert {o["kind"] for o in out} == {"practice", "catch"}
    for o in out:
        assert o["distance"] == pytest.approx(o["requested"]) == pytest.approx(1.2)
        assert np.hypot(*(np.array(o["probe"]) - o["ref"])) == pytest.approx(1.2)
        assert np.abs(o["probe"]).max() <= 1 + 1e-9


def test_placement_continues_per_subject_and_condition():
    c = toy()
    first = js(c, 'Task.startPlacement("s1")')
    assert first["start"] == 0 and first["settings"]["K"] == 5
    c.eval('localStorage.setItem("oddity-placement:toy:toy-1:s1|mode=a | level=2", JSON.stringify({ next_index: 37, retired: [{ ref: [0, 0], d: 0.1 }] }));')
    again = js(c, 'Task.startPlacement("s1")')
    assert again["start"] == 37 and again["n_retired_loaded"] == 1
    assert js(c, 'Task.startPlacement("s2")')["start"] == 0                       # another subject starts afresh
    assert first["seed"] != js(c, 'Task.startPlacement("s2")')["seed"]


def test_trial_record_scores_the_answer():
    c = toy()
    c.eval('Task.startPlacement("s1");')
    for resp in (1, 2, 3):
        r = js(c, f"(() => {{ const t = Task.planTrial(false); return {{ odd: t.odd, rec: Task.trialRecord(t, 5, 's1', '1', "
                  f"{{ response: {resp}, rt_ms: 800, response_input: 'ArrowUp', shown_ms: 1000 }}, null) }}; }})()")
        rec = r["rec"]
        assert rec["correct"] == (resp == r["odd"]) and rec["odd_position"] == r["odd"] and rec["response"] == resp
        assert rec["stimulus_ref"]["sum"] == pytest.approx(sum(rec["ref_xy"]))
        assert rec["images"] == [dict(k=0), dict(k=1), dict(k=2)] and rec["context"]["mode"] == "a"
        assert rec["condition"] == "mode=a | level=2" and rec["trial"] == 5 and rec["flags"] == []
    rec = js(c, "Task.trialRecord(Task.planTrial(false), 1, 's', '1', { response: 1 }, null, ['blur'])")
    assert rec["flags"] == ["blur"]


@pytest.mark.parametrize("layout,keys", [
    ("triangle", dict(ArrowUp=1, ArrowLeft=2, ArrowRight=3, ArrowDown=0, Digit1=1, Numpad3=3, KeyA=0)),
    ("row", dict(ArrowLeft=1, ArrowUp=2, ArrowDown=2, ArrowRight=3, Digit2=2)),
])
def test_keys_point_at_the_images(layout, keys):
    c = toy(dict(config=dict(layout=layout)))
    for code, pos in keys.items():
        assert js(c, f"Task.keyPosition({json.dumps(code)})") == pos


def test_pixels_gamma_background_and_aperture():
    c = toy(dict(config=dict(gamma=2.2, background=0.2)))
    px = np.array(js(c, "Array.from(Task.pixels({ lum: new Float64Array(16).fill(0.5) }))")).reshape(16, 4)
    assert (px[:, :3] == round(255 * 0.5 ** (1 / 2.2))).all() and (px[:, 3] == 255).all()
    px = np.array(js(c, "Array.from(Task.pixels({ uniform: [1, 0.25, 0] }))")).reshape(16, 4)
    assert (px[:, :3] == [255, round(255 * 0.25 ** (1 / 2.2)), 0]).all()
    rgb = np.linspace(0, 1, 48)
    px = np.array(js(c, f"Array.from(Task.pixels({{ rgb: {json.dumps(rgb.tolist())} }}))")).reshape(16, 4)
    assert (px[:, :3] == np.round(255 * rgb.reshape(16, 3) ** (1 / 2.2))).all()
    # sRGB transfer curve
    c = toy(dict(config=dict(gamma="srgb")))
    srgb = lambda L: 12.92 * L if L <= 0.0031308 else 1.055 * L ** (1 / 2.4) - 0.055
    for L in (0.0, 0.002, 0.2, 1.0):
        assert js(c, f"Task.encode({L})") == round(255 * srgb(L))
    # circular aperture: the corners of the image are the background
    c = context(stimulus_js=TOY.replace('aperture: "square"', 'aperture: "circle", aperture_edge_px: 1').replace("size: 4", "size: 16")
                .replace("Float64Array(16)", "Float64Array(256)"), over=dict(config=dict(gamma=1, background=[0.2, 0.4, 0.6])))
    px = np.array(js(c, "Array.from(Task.pixels({ lum: new Float64Array(256).fill(1) }))")).reshape(16, 16, 4)
    assert (px[0, 0, :3] == [51, 102, 153]).all() and (px[8, 8, :3] == 255).all()


def test_wrong_image_size_is_refused():
    c = toy()
    with pytest.raises(Exception, match="has 9 values, not 16"):
        c.eval("Task.pixels({ lum: new Float64Array(9) })")
    with pytest.raises(Exception, match="exactly one of"):
        c.eval("Task.pixels({})")


def test_csv_flattens_arrays_and_objects():
    c = toy()
    csv = js(c, 'Task.toCSV([{ a: 1, xy: [0.5, -1], s: { k: "x,y" }, im: [{ m: 1 }, { m: 2 }] }])')
    head, row = csv.strip().split("\n")
    assert head == "a,xy_1,xy_2,s.k,im_1.m,im_2.m" and row == '1,0.5,-1,"x,y",1,2'
