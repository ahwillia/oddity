"""Every stimulus set listed in stimuli/index.js meets the interface of core/task.js, plus checks of each set."""
from __future__ import annotations

import os
import re

import numpy as np
import pytest

from jsenv import ROOT, context, js, read

SETS = re.findall(r'name:\s*"([^"]+)"', read("stimuli", "index.js"))


def test_every_folder_is_listed():
    folders = sorted(d for d in os.listdir(os.path.join(ROOT, "stimuli"))
                     if os.path.isdir(os.path.join(ROOT, "stimuli", d)) and not d.endswith("-tmp"))    # -tmp: made by test_browser
    assert sorted(SETS) == folders


@pytest.mark.parametrize("name", SETS)
def test_set_meets_the_interface(name):
    c = context(name)
    s = js(c, "({ name: STIMULUS.name, version: STIMULUS.version, size: STIMULUS.size, axes: Task.axes(), "
              "options: STIMULUS.options || [] })")
    assert s["name"] == name and isinstance(s["version"], str) and s["version"]
    assert isinstance(s["size"], int) and s["size"] > 0 and len(s["axes"]) == 2
    n = s["size"]
    # every combination of option values: a condition name, and images of the right size in range at the corners
    combos = [{}]
    for o in s["options"]:
        assert o["value"] in [ch[0] for ch in o["choices"]]
        combos = [dict(cb, **{o["id"]: ch[0]}) for cb in combos for ch in o["choices"]]
    conds = set()
    for cb in combos:
        c = context(name, over=dict(options=cb))
        conds.add(js(c, "Task.condition()"))
        c.eval('Task.startPlacement("s");')
        out = js(c, """[[-1, -1], [1, 1], [-1, 1], [0.3, -0.2]].map(xy => {
            const ctx = STIMULUS.trial ? STIMULUS.trial(Task.options, { rand: Math.random, randint: k => Math.floor(Math.random() * k) }) : null;
            JSON.stringify(ctx);                                   // the context must be plain data
            const im = STIMULUS.image(xy, 1, ctx, Task.options), v = im.lum || im.rgb || im.uniform;
            let lo = Infinity, hi = -Infinity; for (const x of v) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
            return { kind: im.lum ? "lum" : im.rgb ? "rgb" : "uniform", len: v.length, lo, hi, px: Task.pixels(im).length,
                     log: im.log === undefined ? null : im.log, desc: STIMULUS.describe ? STIMULUS.describe(xy, Task.options) : null };
        })""")
        for o in out:
            assert o["len"] == dict(lum=n * n, rgb=3 * n * n, uniform=3)[o["kind"]] and o["px"] == 4 * n * n
            assert -1e-9 <= o["lo"] and o["hi"] <= 1 + 1e-9                 # linear light, inside the display's range
    assert len(conds) == len(combos)                                       # different options, different conditions


# ---------- colour patches ----------
def _lab_to_linear(L, a, b):
    f = lambda t: t ** 3 if t > 6 / 29 else 3 * (6 / 29) ** 2 * (t - 4 / 29)
    fy = (L + 16) / 116
    xyz = np.array([0.95047 * f(fy + a / 500), f(fy), 1.08883 * f(fy - b / 200)])
    M = np.array([[3.2404542, -1.5371385, -0.4985314], [-0.9692660, 1.8760108, 0.0415560], [0.0556434, -0.2040259, 1.0572252]])
    return M @ xyz


def test_colour_patches_are_cielab_and_in_gamut():
    for L, radius in ((50, 20), (60, 20), (70, 25)):
        c = context("color-patches", over=dict(options=dict(lightness=L)))
        for xy in ([0, 0], [1, 1], [-1, 1], [0.4, -0.7]):
            im = js(c, f"STIMULUS.image({xy}, 0, null, Task.options).uniform")
            assert im == pytest.approx(_lab_to_linear(L, radius * xy[0], radius * xy[1]), abs=1e-12)
            assert js(c, f"STIMULUS.describe({xy}, Task.options)") == pytest.approx(dict(L=L, a=radius * xy[0], b=radius * xy[1]))
        g = np.linspace(-1, 1, 41)
        rgb = np.array([_lab_to_linear(L, radius * x, radius * y) for x in g for y in g])
        assert rgb.min() >= 0 and rgb.max() <= 1
        bg = js(c, "Array.from(Task.pixels({ uniform: STIMULUS.background(Task.options) }).slice(0, 3))")
        assert bg[0] == bg[1] == bg[2]                                    # a neutral grey of the same lightness
        assert _lab_to_linear(L, 0, 0)[1] == pytest.approx(js(c, "STIMULUS.background(Task.options)")[1])
