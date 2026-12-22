"""End-to-end test in a real browser: whole sessions run in headless Chrome with a scripted observer, and the data
file is checked against what the observer did. Skipped when Chrome is not installed.

The scripted observer cycles through four kinds of answer: the correct image by arrow key before the images
vanish, the correct image by click after they vanish, always the up arrow, and always a click on image 3.
The page address can ask it to disturb the session: &robot=blur (the window loses focus during the third trial),
&robot=nostorage (the browser refuses to store anything), &robot=corrupt (the browser spoils the images), &robot=capture (presses C during the fourth trial).
"""
from __future__ import annotations

import functools
import html
import http.server
import json
import os
import re
import shutil
import subprocess
import threading

import pytest

from jsenv import ROOT

CHROME = next((p for p in ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", shutil.which("google-chrome"),
                           shutil.which("chromium"), shutil.which("chromium-browser")] if p and os.path.exists(p)), None)
pytestmark = pytest.mark.skipif(CHROME is None, reason="Chrome is not installed")

DRIVER = """
<script>window.CORE_CONFIG.n_practice = 2; window.CORE_CONFIG.break_every = 5;
const ROBOT = new URLSearchParams(location.search).get("robot");
if (ROBOT === "nostorage") Storage.prototype.setItem = () => { throw new Error("storage is full"); };
if (ROBOT === "corrupt") {                      // a browser that spoils the top strip of every image it is given
  const put = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (id, x, y) {
    if (this.canvas.dataset.position) for (let i = 0; i < 4 * id.width * 8; i += 4) id.data[i] = 255 - id.data[i];
    return put.call(this, id, x, y);
  };
}</script>
<script>
window.onerror = m => { const p = document.createElement("pre"); p.id = "ERR"; p.textContent = m; document.body.appendChild(p); };
window.addEventListener("unhandledrejection", e => window.onerror(String(e.reason && e.reason.message || e.reason)));
Task.start(window.STIMULUS);
const DID = [], GM = [], CM = []; let shown = null, started = false, captured = 0;
const on = id => document.getElementById(id).classList.contains("on");
const KEY = { 1: "ArrowUp", 2: "ArrowLeft", 3: "ArrowRight" };
const tick = setInterval(() => {
  const go = document.getElementById("go");
  if (!go) return;                              // the screens are not built yet
  if (!started) {
    if (!go.disabled) { started = true; document.getElementById("subject").value = "robot"; go.click(); }
    return;
  }
  if (on("card")) {                             // the screen size check, on a screen with 4.5 CSS pixels per mm
    const s = document.getElementById("cm-slider"), r = document.getElementById("cm-rect");
    s.value = 85.6 * 4.5; s.dispatchEvent(new Event("input"));
    const b = r.getBoundingClientRect();
    CM.push({ set: +s.value, width: b.width, height: b.height });
    document.getElementById("cm-ok").click();
    return;
  }
  if (on("gamma")) {                            // the display check, on a display whose gamma is 1.8
    const g = document.getElementById("gamma").dataset, u = v => (v / 255) ** 1.8, s = document.getElementById("gm-slider");
    s.value = Math.round(255 * ((u(+g.low) + u(+g.high)) / 2) ** (1 / 1.8)); s.dispatchEvent(new Event("input"));
    const cv = document.getElementById("gm-canvas"), bg = document.getElementById("gm-bg");
    const px = (c, x, y) => c.getContext("2d").getImageData(x, y, 1, 1).data[0];
    GM.push({ low: +g.low, high: +g.high, set: +s.value, centre: px(cv, cv.width / 2, cv.height / 2), corner: px(cv, 0, 0),
              rows: [px(bg, 0, 0), px(bg, 0, 1), px(bg, 3, 2), px(bg, bg.width - 1, bg.height - 1 - (bg.height - 1) % 2 + 1 - 1)],
              size: cv.width, css: cv.getBoundingClientRect().width, surround: [bg.width, bg.height], inner: [innerWidth, innerHeight] });
    document.getElementById("gm-ok").click();
    return;
  }
  const finished = Task.records.some(r => r.type === "session_end");
  if (on("pause") && !finished) { document.getElementById("resume").click(); return; }
  if (on("pause") && finished) {
    clearInterval(tick);
    const pre = document.createElement("pre"); pre.id = "RESULT";
    pre.textContent = JSON.stringify({ did: DID, gm: GM, cm: CM, records: Task.records, stored: Object.keys(localStorage),
                                       background: getComputedStyle(document.body).backgroundColor,
                                       end_text: document.getElementById("pause-text").textContent,
                                       debug: [getComputedStyle(document.getElementById("debug-bar")).display, document.getElementById("debug-status").textContent, document.getElementById("debug-link").download, (document.getElementById("debug-link").href || "").slice(0, 5)],
                                       radius: [...document.querySelectorAll("#stim canvas")].map(c => c.style.borderRadius) });
    document.body.appendChild(pre);
    return;
  }
  const stim = document.getElementById("stim");
  if (on("trial") && stim.style.visibility === "visible" && Task.current) {
    if (shown === null) {
      shown = performance.now();
      if (ROBOT === "blur" && DID.length === 2) window.dispatchEvent(new Event("blur"));
      return;
    }
    const kind = DID.length % 4, late = kind === 1 || kind === 3, waited = performance.now() - shown;
    if (ROBOT === "capture" && DID.length === 3 && waited > 100 && captured++ === 0) window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyC" }));
    if (waited < (late ? 1300 : 200)) return;
    const pos = kind < 2 ? Task.current.odd : kind === 2 ? 1 : 3, click = kind === 1 || kind === 3;
    const top = document.querySelector('#stim canvas[data-position="1"]');
    DID.push({ pos, input: click ? "click" : KEY[pos], late, odd: Task.current.odd, opacity: stim.style.opacity,
               pixel: top.getContext("2d").getImageData(top.width / 2, top.height / 2, 1, 1).data[0] });
    shown = null;
    if (click) document.querySelector(`#stim canvas[data-position="${pos}"]`).click();
    else window.dispatchEvent(new KeyboardEvent("keydown", { code: KEY[pos] }));
  }
}, 20);
</script>
"""


# A second experiment, written to probe-tmp/ for the test and removed afterwards: a page with the scripts in
# <head>, and a stimulus set that uses what the colour example does not.
PAGE = """<!doctype html><html><head><meta charset="utf-8">
<script src="../core/config.js"></script><script src="../core/placement.js"></script><script src="../core/task.js"></script>
<script src="stimulus.js"></script>
<script>Task.start(window.STIMULUS);</script></head><body></body></html>"""
PROBE_SET = {
    "index.html": PAGE,
    "table.js": "window.PROBE_TABLE = [1, 2, 3];",
    "stimulus.js": """
window.STIMULUS = {
  name: "probe-tmp", version: null, size: null, scripts: ["table.js"],
  config: { background: 0.35, aperture: "square" },
  options: [],
  init() {                                   // version, size and options are only known once table.js has loaded
    this.version = "probe-7"; this.size = 8 * window.PROBE_TABLE.length;
    this.options = [{ id: "tilt", choices: [["flat", "flat"], ["steep", "steep"]], value: "flat" }];
  },
  axes: opt => [opt.tilt + " x", "y"],
  trial: (opt, rng) => ({ seed: rng.randint(1000) }),
  image(xy, k, context) {
    return { lum: new Float64Array(this.size * this.size).fill((xy[0] + 1) / 2), log: { k, seed: context.seed, x: xy[0] } };
  },
  info: () => ({ table: window.PROBE_TABLE }),
  fingerprints: { "tilt=flat": "0123456789abcdef" },
};
""",
}


# A third experiment, with movies: 12 frames, 50 ms each, whose grey level counts the frame (0, 20, 40, ... of 255).
MOVIE_SET = {
    "index.html": PAGE,
    "stimulus.js": """
window.STIMULUS = {
  name: "movie-tmp", version: "movie-1", size: 16,
  config: { gamma: 1, background: 0, aperture: "square" },
  image(xy, k) {
    const frame = j => ({ lum: new Float64Array(256).fill(20 * j / 255) });
    return { frames: Array.from({ length: 12 }, (_, j) => frame(j)), frame_ms: 50, log: { x: xy[0] } };
  },
};
""",
}

START = "<script>Task.start(window.STIMULUS);</script>"


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    """The repository served over HTTP. Each experiment folder gets a _robot.html: its page with the scripted
    observer in place of the plain Task.start()."""
    probe = os.path.join(ROOT, "probe-tmp")
    os.makedirs(probe, exist_ok=True)
    movie = os.path.join(ROOT, "movie-tmp")
    os.makedirs(movie, exist_ok=True)
    for folder, files in ((probe, PROBE_SET), (movie, MOVIE_SET)):
        for name, text in files.items():
            with open(os.path.join(folder, name), "w") as f:
                f.write(text)
    robots = []
    for folder in ("example", "probe-tmp", "movie-tmp"):
        page = open(os.path.join(ROOT, folder, "index.html")).read()
        assert page.count(START) == 1
        robots.append(os.path.join(ROOT, folder, "_robot.html"))
        with open(robots[-1], "w") as f:
            f.write(page.replace(START, DRIVER))
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ROOT)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", tmp_path_factory
    srv.shutdown()
    os.remove(robots[0])
    shutil.rmtree(probe)
    shutil.rmtree(movie)


def dom(site, query, page="example/_robot.html"):
    url, tmp = site
    out = subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={tmp.mktemp('chrome')}",
                          "--window-size=1200,900", "--virtual-time-budget=3000000", "--dump-dom", f"{url}/{page}{query}"],
                         capture_output=True, text=True, timeout=600).stdout
    err = re.search(r'<pre id="ERR">(.*?)</pre>', out, re.S)
    assert not err, html.unescape(err.group(1))
    return out


def session(site, query, folder="example"):
    m = re.search(r'<pre id="RESULT">(.*?)</pre>', dom(site, query, f"{folder}/_robot.html"), re.S)
    assert m, "the session did not finish"
    return json.loads(html.unescape(m.group(1)))


def check(out, n_trials, n_practice=2):
    R, did = out["records"], out["did"]
    head, trials = R[0], [r for r in R if r["type"] == "trial"]
    assert head["type"] == "session" and [r["type"] for r in R[-2:]] == ["placement_summary", "session_end"]
    assert R[-1]["n_trials"] == len(trials) and R[-1]["n_flagged"] == sum(bool(t["flags"]) for t in trials)
    # the display showed what was computed: whole device pixels, and the canvas holds the computed values
    assert head["display"]["pixel_exact"] is True and head["display"]["readback"] is True
    assert head["display"]["frame_ms"] is None or 2 < head["display"]["frame_ms"] < 50
    assert len(head["checks"]["fingerprint"]) == 16 and head["checks"]["repeatable"] and head["checks"]["fits"] is True
    assert [t["practice"] for t in trials] == [True] * n_practice + [False] * n_trials
    assert [t["trial"] for t in trials] == list(range(1, n_practice + 1)) + list(range(1, n_trials + 1))
    assert len(did) == len(trials)
    for t, d in zip(trials, did):
        assert t["response"] == d["pos"] and t["response_input"] == d["input"] and t["odd_position"] == d["odd"]
        assert t["correct"] == (d["pos"] == d["odd"])
        if d["late"]:                   # the images had vanished: shown for view_ms, to within a frame or two
            assert d["opacity"] == "0" and 990 <= t["shown_ms"] <= 1060 and t["rt_ms"] > t["shown_ms"]
        else:
            assert d["opacity"] == "1" and t["shown_ms"] is None and t["rt_ms"] < 1000
        assert t["condition"] == head["condition"] and len(t["images"]) == 3
        assert t["placement"] == ("practice" if t["practice"] else t["placement"]) and t["placement"] in ("practice", "catch", "interleaved")
        if t["placement"] == "interleaved":
            assert t["ref_id"] is not None and t["ref_trial"] >= 1
    assert all(t["correct"] for i, t in enumerate(trials) if i % 4 < 2)      # the observer's two "correct" kinds
    assert any(k.startswith("oddity-placement:") for k in out["stored"])          # the placement state was saved
    # discs are clipped, so no canvas corner covers a neighbour; square images are not
    assert out["radius"] == (["50%"] * 3 if head["config"]["aperture"] == "circle" else [""] * 3)
    return head, trials


def test_front_page_forwards_to_the_example(site):
    page = dom(site, "", page="index.html")
    assert "Colour odd-one-out" in page and '<button id="go">Start</button>' in page


def test_colour_session(site):
    out = session(site, "?trials=14&lightness=60&session=3")
    head, trials = check(out, 14)
    # the fingerprint is the one the example declares (computed in Python's V8), and nothing was flagged
    assert head["checks"]["fingerprint"] == head["checks"]["fingerprint_expected"] == "a6c1ea8fd878138f"
    assert head["checks"]["storage"] is True and all(t["flags"] == [] for t in trials)
    assert out["records"][-1]["storage_ok"] is True and "storage_failed" not in out["records"][-1]["warnings"]
    assert head["stimulus"]["name"] == "color-patches" and head["options"] == dict(lightness=60)
    assert head["condition"] == "L*=60 | radius=20" and head["session"] == "3" and head["config"]["n_trials"] == 14
    assert head["stimulus"]["axes"] == ["a*", "b*"] and head["config"]["gamma"] == "srgb"
    for t in trials:
        assert t["stimulus_ref"]["L"] == 60 and abs(t["stimulus_ref"]["a"] - 20 * t["ref_xy"][0]) < 1e-9
        odd = t["odd_position"] - 1
        assert t["images"][odd] != t["images"][(odd + 1) % 3] and t["images"][(odd + 1) % 3] == t["images"][(odd + 2) % 3]
    g = round(255 * (1.055 * head["background"][0] ** (1 / 2.4) - 0.055))
    assert out["background"] == f"rgb({g}, {g}, {g})"


def test_session_of_a_second_experiment(site):
    """A temporary experiment that uses what the colour example does not: scripts, init(), trial(), lum images,
    axes(opt), and a page that calls Task.start() from <head>."""
    out = session(site, "?trials=6&tilt=steep", folder="probe-tmp")
    head, trials = check(out, 6)
    assert head["stimulus"] == dict(name="probe-tmp", version="probe-7", axes=["steep x", "y"], size=24, info=dict(table=[1, 2, 3]))
    assert head["condition"] == "tilt=steep" and head["config"]["background"] == 0.35
    for t in trials:
        assert set(t["context"]) == {"seed"} and 0 <= t["context"]["seed"] < 1000
        assert [im["seed"] for im in t["images"]] == [t["context"]["seed"]] * 3 and [im["k"] for im in t["images"]] == [0, 1, 2]
        odd = t["odd_position"] - 1
        assert t["images"][odd]["x"] == t["probe_xy"][0] and t["images"][(odd + 1) % 3]["x"] == t["ref_xy"][0]


def test_movie_session(site):
    """Movies play: the canvas shows a later frame when the answer comes, the frames shown are counted, and the
    movie stops when the images are hidden."""
    out = session(site, "?trials=6", folder="movie-tmp")
    head, trials = check(out, 6)
    for t, d in zip(trials, out["did"]):
        m = t["movie"]
        assert m["n_frames"] == [12, 12, 12] and m["frame_ms"] == [50, 50, 50]
        assert d["pixel"] % 20 == 0 and d["pixel"] <= 220                 # the canvas holds one of the frames
        if d["late"]:                    # 1000 ms of 50 ms frames, hidden before the 20th change; the movie has looped
            assert 15 <= m["frames_shown"] + m["frames_skipped"] <= 20
        else:                            # answered after 200 to 300 ms: frame 3 to 7 was on the screen
            assert 60 <= d["pixel"] <= 140 and 3 <= m["frames_shown"] + m["frames_skipped"] <= 7
    assert all("movie" not in t for t in check(session(site, "?trials=2"), 2)[1])     # still images: no movie entry


def test_an_unknown_option_value_is_reported(site):
    url, tmp = site
    out = subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={tmp.mktemp('chrome')}",
                          "--virtual-time-budget=20000", "--dump-dom", f"{url}/example/index.html?lightness=99"],
                         capture_output=True, text=True, timeout=120).stdout
    assert 'no choice "99"' in out and "Could not start" in out


def test_check_in_the_page(site):
    page = dom(site, "?check=1", page="example/index.html")
    assert "Interface check (3 option combinations): passed." in page
    assert "Fingerprints, to paste into the stimulus set" in page and "a6c1ea8fd878138f" in page


def test_losing_focus_flags_the_trial(site):
    out = session(site, "?trials=4&robot=blur")
    head, trials = check(out, 4)
    assert ["blur" in t["flags"] for t in trials] == [False, False, True, False, False, False]
    events = [r for r in out["records"] if r["type"] == "event" and r["event"] == "blur"]
    assert len(events) == 1 and events[0]["trial"] == 1                  # the third trial is main trial 1 (2 practice)
    assert out["records"][-1]["flags"].get("blur") == 1 and "1 trial was flagged" in out["end_text"]


def test_storage_failure_is_recorded_and_reported(site):
    out = session(site, "?trials=3&robot=nostorage")
    R = out["records"]
    assert R[0]["checks"]["storage"] is False and "no_storage" in [w["code"] for w in R[0]["checks"]["warnings"]]
    assert R[-1]["type"] == "session_end" and R[-1]["storage_ok"] is False
    assert sum(r["type"] == "trial" for r in R) == 5 and out["stored"] == []       # the session still ran; nothing was stored


def test_wrong_fingerprint_blocks_the_start(site):
    # the probe experiment declares a fingerprint for tilt=flat only, and a wrong one
    page = dom(site, "?tilt=flat", page="probe-tmp/index.html")
    assert re.search(r'<button id="go" disabled="">Start</button>', page)
    assert "Cannot start: The stimuli are not the ones this experiment was set up with" in page and "expected 0123456789abcdef" in page
    page = dom(site, "?tilt=steep", page="probe-tmp/index.html")                    # no fingerprint given: not checked
    assert '<button id="go">Start</button>' in page and "Cannot start" not in page


def test_start_screen_warns_when_the_images_do_not_fit(site):
    url, tmp = site
    out = subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={tmp.mktemp('chrome')}", "--window-size=500,400",
                          "--virtual-time-budget=20000", "--dump-dom", f"{url}/example/index.html"],
                         capture_output=True, text=True, timeout=120).stdout
    assert "Warning: The images need" in out and '<button id="go">Start</button>' in out      # a warning does not block


def test_display_check_measures_gamma(site):
    """A scripted observer whose display has gamma 1.8 makes the five settings: the header holds them and the fit."""
    out = session(site, "?trials=3&gamma_match=log")
    check(out, 3)
    head, gm = out["records"][0], out["records"][0]["gamma_match"]
    assert gm["mode"] == "log" and not gm["reused"] and not gm["applied"] and gm["valid"] and gm["pixel_exact"]
    assert [s["level"] for s in gm["settings"]] == [0.5, 0.5, 0.5, 0.25, 0.75] and abs(gm["gamma"] - 1.8) < 0.03
    assert gm["spread"] < 0.05 and set(gm["gamma_by_level"]) == {"0.5", "0.25", "0.75"}
    assert head["config"]["gamma"] == "srgb" and gm["nominal_gamma"] == "srgb"          # "log" leaves the images alone
    half = gm["settings"][0]["value"]
    assert [(s["low"], s["high"]) for s in gm["settings"]] == [(0, 255)] * 3 + [(0, half), (half, 255)]
    for g, s in zip(out["gm"], gm["settings"]):                                         # the patch that was shown
        assert g["rows"] == [s["high"], s["low"], s["high"], s["high"]] and g["centre"] == g["corner"] == s["value"] == g["set"]
        assert g["css"] * head["device_pixel_ratio"] == g["size"] == gm["patch_device_px"]
        assert g["surround"] == gm["surround_device_px"] == [v * head["device_pixel_ratio"] for v in g["inner"]]   # the whole window
    assert any(k.startswith("oddity-gamma:") for k in out["stored"])
    assert not [r for r in out["records"] if r["type"] == "warning" and r["code"].startswith("gamma_match")]


def test_display_check_can_set_the_gamma(site):
    out = session(site, "?trials=3&gamma_match=apply")
    check(out, 3)
    head = out["records"][0]
    assert head["gamma_match"]["applied"] and head["config"]["gamma"] == head["gamma_match"]["gamma"]
    assert abs(head["config"]["gamma"] - 1.8) < 0.03 and head["gamma_match"]["nominal_gamma"] == "srgb"


def test_screen_size_check(site):
    """A scripted observer whose screen has 4.5 CSS pixels per millimetre matches the rectangle to a card."""
    out = session(site, "?trials=3&card_match=log&gamma_match=log")           # both checks, the size check first
    check(out, 3)
    head = out["records"][0]
    cm, dpr = head["card_match"], head["device_pixel_ratio"]
    assert cm["mode"] == "log" and not cm["reused"] and cm["valid"] and len(cm["settings"]) == 2
    assert abs(cm["css_px_per_mm"] - 4.5) < 0.01 and abs(cm["device_px_per_mm"] - 4.5 * dpr) < 0.01 and cm["spread_percent"] == 0
    size = head["stimulus"]["size"] * head["config"]["display_scale"]         # an image, in device pixels
    assert abs(cm["image_mm"] - size / (4.5 * dpr)) < 0.05
    assert cm["screen_mm"] == [round(v / cm["css_px_per_mm"]) for v in head["screen"]]
    for c in out["cm"][:2]:                                                    # the rectangle had the card's shape
        assert c["width"] == c["set"] == 385 and abs(c["width"] / c["height"] - 85.60 / 53.98) < 0.002
    assert head["gamma_match"]["valid"] and len(out["gm"]) >= 5
    assert any(k.startswith("oddity-card:") for k in out["stored"])
    assert not [r for r in out["records"] if r["type"] == "warning" and r["code"].startswith(("card_match", "gamma_match"))]


def test_debug_mode_keeps_the_images_and_captures(site):
    """?debug=1: the images stay until the answer, and C saves what the canvases hold and checks it."""
    out = session(site, "?trials=4&debug=1&robot=capture")
    R = out["records"]
    head, trials = R[0], [r for r in R if r["type"] == "trial"]
    assert head["config"]["debug"] is True and head["config"]["view_ms"] is None and head["config"]["blank_ms"] == 0
    assert not any("slow_images" in t["flags"] for t in trials)
    assert len(trials) == 6 and all(t["shown_ms"] is None for t in trials)            # never hidden before the answer
    assert all(d["opacity"] == "1" for d in out["did"])                              # also for the late answers
    caps = [r for r in R if r["type"] == "event" and r["event"] == "capture"]
    assert len(caps) == 1 and caps[0]["trial"] == 2 and caps[0]["readback_mismatch"] == [0, 0, 0]
    assert caps[0]["file"] == "color-patches_robot_s1_debug_trial2_capture1.png" and len(caps[0]["images"]) == 3
    assert caps[0]["ref_xy"] == trials[3]["ref_xy"] and caps[0]["probe_xy"] == trials[3]["probe_xy"]
    assert [("captured" in t["flags"]) for t in trials] == [False, False, False, True, False, False]
    assert out["debug"][0] != "none" and "hold exactly the computed pixels" in out["debug"][1] and out["debug"][1].startswith("Saved color-patches_robot")
    assert out["debug"][2] == caps[0]["file"] and out["debug"][3] == "blob:"              # the image was made and linked
    plain = session(site, "?trials=2")
    assert plain["debug"][0] == "none" and plain["records"][0]["config"]["debug"] is False


def test_a_spoiled_canvas_flags_the_trial(site):
    """Every trial's canvases are compared with the images that were drawn; a browser that alters them is caught."""
    out = session(site, "?trials=3&robot=corrupt")
    R = out["records"]
    trials = [r for r in R if r["type"] == "trial"]
    assert all("canvas_mismatch" in t["flags"] for t in trials)
    assert len([r for r in R if r["type"] == "warning" and r["code"] == "canvas_mismatch"]) == 1
    assert R[0]["display"]["readback"] is False
    clean = session(site, "?trials=3")
    assert not any("canvas_mismatch" in t["flags"] for t in clean["records"] if t["type"] == "trial")
