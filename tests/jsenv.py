"""Runs the task's JavaScript in Python (V8, via mini-racer), without a browser, for the tests."""
from __future__ import annotations

import json
import os

import pytest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
MiniRacer = pytest.importorskip("py_mini_racer").MiniRacer

# What the scripts expect of a browser and V8 alone does not provide.
STUBS = """
var window = globalThis;
var atob = function (s) {
  var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = [], buf = 0, bits = 0;
  for (var i = 0; i < s.length; i++) { var c = s[i]; if (c === '=') break;
    buf = ((buf << 6) | A.indexOf(c)) & 0xffffff; bits += 6;
    if (bits >= 8) { bits -= 8; out.push(String.fromCharCode((buf >> bits) & 255)); } }
  return out.join(''); };
var crypto = { getRandomValues: function (a) { for (var i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 4294967296); return a; } };
var performance = { now: function () { return Date.now(); } };
var __store = {};
var localStorage = { getItem: function (k) { return k in __store ? __store[k] : null; },
                     setItem: function (k, v) { __store[k] = String(v); } };
"""


def read(*parts):
    return open(os.path.join(ROOT, *parts)).read()


def context(stimulus=None, stimulus_js=None, over=None):
    """A JS context with the core loaded and, if given, a stimulus set set up: `stimulus` is a folder of the
    repository holding a stimulus.js (e.g. "example"), `stimulus_js` is source text."""
    c = MiniRacer()
    c.eval(STUBS)
    for f in ("config.js", "placement.js", "task.js"):
        c.eval(read("core", f))
    if stimulus_js is not None:
        c.eval(stimulus_js)
    elif stimulus is not None:
        c.eval(read(stimulus, "stimulus.js"))
        for f in js(c, "window.STIMULUS.scripts || []"):
            c.eval(read(stimulus, f))
        c.eval("if (window.STIMULUS.init) window.STIMULUS.init();")
    if stimulus is not None or stimulus_js is not None:
        c.eval(f"Task.setup(window.STIMULUS, {json.dumps(over or {})});")
    return c


def js(c, expr):
    return json.loads(c.eval(f"JSON.stringify({expr})"))
