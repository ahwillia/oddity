"""The example stimulus set (example/stimulus.js), and Task.check, the interface check for any set."""
from __future__ import annotations

import numpy as np
import pytest

from jsenv import context, js

GOOD = """window.STIMULUS = { name: "t", version: "1", size: 4,
  options: [{ id: "m", choices: [["a", "A"], ["b", "B"]], value: "a" }],
  trial: (opt, rng) => ({ seed: rng.randint(9) }),
  image: (xy, k, ctx, opt) => ({ lum: new Float64Array(16).fill((xy[0] + 1) / 2), log: { k } }) };"""


def check(src):
    return js(context(stimulus_js=src), "Task.check(window.STIMULUS)")


def test_check_passes_a_correct_set_and_the_example():
    out = check(GOOD)
    assert out["ok"] and out["problems"] == [] and out["combinations"] == 2 and set(out["fingerprints"]) == {"m=a", "m=b"}
    out = js(context("example"), "Task.check(window.STIMULUS)")
    assert out["ok"] and out["problems"] == [] and out["combinations"] == 3
    # the example's declared fingerprints are the ones its images have
    assert out["fingerprints"] == js(context("example"), "window.STIMULUS.fingerprints")


@pytest.mark.parametrize("change,problem", [
    (("(xy[0] + 1) / 2", "xy[0]"), "is outside 0 ... 1"),                                   # values below 0
    (("Float64Array(16)", "Float64Array(9)"), "has 9 values, not 16"),                      # wrong image size
    (("log: { k }", "log: { f: 1n }"), "is not plain data"),                                # a log that cannot be saved
    (("({ seed: rng.randint(9) })", "({ f: 1n })"), "trial() (options"),                    # a context that cannot be saved
    (("fill((xy[0] + 1) / 2)", "fill(NaN)"), "contains NaN"),
    (('name: "t", version: "1", size: 4,', 'name: "t", version: "1", size: 4, condition: () => "same",'), "give the same condition"),
    (('size: 4,', 'size: 4, background: () => 1.5,'), "background"),
    (('version: "1"', 'version: 1'), "name and version must be strings"),
    (("fill((xy[0] + 1) / 2)", "fill(Math.random())"), "different image when called twice"),         # hidden randomness
    (('size: 4,', 'size: 4, fingerprints: { "m=a": "0000000000000000" },'), "but the set gives 0000000000000000"),
    (('size: 4,', 'size: 4, config: { blank_ms: -1 },'), "longer than the -1 ms gap"),             # images slower than the gap
])
def test_check_reports_a_broken_set(change, problem):
    assert change[0] in GOOD
    out = check(GOOD.replace(*change))
    assert not out["ok"] and any(problem in p for p in out["problems"]), out["problems"]


def test_check_of_a_set_without_an_image_function():
    c = context()
    out = js(c, 'Task.check({ name: "x", version: "1", size: 4 })')
    assert out == dict(ok=False, problems=['the stimulus set does not define "image"'], combinations=0)


# ---------- the fingerprint ----------
def fp(src, over=None):
    return js(context(stimulus_js=src, over=over), "Task.fingerprint()")


def test_fingerprint_follows_the_images_and_nothing_else():
    base = fp(GOOD)
    assert len(base["fingerprint"]) == 16 and base["repeatable"] and base["image_ms"] >= 0
    assert fp(GOOD)["fingerprint"] == base["fingerprint"]                                       # the same every time
    # display settings do not change it
    assert fp(GOOD, dict(config=dict(gamma="srgb", background=0.7, aperture="square", display_scale=3)))["fingerprint"] == base["fingerprint"]
    # anything that changes an image does: a different function, one changed pixel, a different size
    assert fp(GOOD.replace("(xy[0] + 1) / 2", "(xy[1] + 1) / 2"))["fingerprint"] != base["fingerprint"]
    one_pixel = GOOD.replace("({ lum: new Float64Array(16).fill((xy[0] + 1) / 2), log: { k } })",
                             "{ const a = new Float64Array(16).fill((xy[0] + 1) / 2); if (xy[0] === 0.5) a[7] += 1e-3; return { lum: a }; }")
    assert "a[7]" in one_pixel and fp(one_pixel)["fingerprint"] != base["fingerprint"]
    assert fp(GOOD.replace("size: 4", "size: 5").replace("Float64Array(16)", "Float64Array(25)"))["fingerprint"] != base["fingerprint"]
    # an image that uses the trial's context: the context comes from a fixed random stream, so it is still stable
    ctx = GOOD.replace("fill((xy[0] + 1) / 2)", "fill(ctx.seed / 9)")
    assert fp(ctx)["fingerprint"] == fp(ctx)["fingerprint"] != base["fingerprint"] and fp(ctx)["repeatable"]
    assert not fp(GOOD.replace("fill((xy[0] + 1) / 2)", "fill(Math.random())"))["repeatable"]


def test_colour_example_fingerprint_depends_on_the_condition():
    f = {L: js(context("example", over=dict(options=dict(lightness=L))), "Task.fingerprint().fingerprint") for L in (50, 60, 70)}
    assert len(set(f.values())) == 3


# ---------- the colour example ----------
def _lab_to_linear(L, a, b):
    f = lambda t: t ** 3 if t > 6 / 29 else 3 * (6 / 29) ** 2 * (t - 4 / 29)
    fy = (L + 16) / 116
    xyz = np.array([0.95047 * f(fy + a / 500), f(fy), 1.08883 * f(fy - b / 200)])
    M = np.array([[3.2404542, -1.5371385, -0.4985314], [-0.9692660, 1.8760108, 0.0415560], [0.0556434, -0.2040259, 1.0572252]])
    return M @ xyz


def test_colour_patches_are_cielab_and_in_gamut():
    for L, radius in ((50, 20), (60, 20), (70, 25)):
        c = context("example", over=dict(options=dict(lightness=L)))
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
        assert js(c, "Task.condition()") == f"L*={L} | radius={radius}"
