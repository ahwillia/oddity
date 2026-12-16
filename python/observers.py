"""Simulated observers for checking trial placement and model fits.

An observer has, at every point r of the box, a threshold ellipse: the reference-probe distance at which the
oddity task is 2/3 correct, as a function of direction. Proportion correct at distance d along direction theta is
    p = lapse / 3 + (1 - lapse) * (1/3 + 2/3 * (1 - 2^-(d / tau(theta))^beta))
(p = 2/3 at d = tau when lapse = 0). threshold_distances() gives the true field, to compare fits against.
"""
from __future__ import annotations

import numpy as np

# Thresholds vary about fivefold across the box (smallest at the bottom left), with tilted, elongated ellipses.
VARYING = dict(name="varying_ellipses", a0=0.07, ax=0.3, ay=0.8, aspect=0.5, tilt=0.6, beta=2.0, lapse=0.02)


def ellipse(r, obs):
    x, y = r
    a = obs["a0"] * np.exp(obs["ax"] * x + obs["ay"] * y)
    return a, obs["aspect"] * a, obs["tilt"] * x


def tau(r, theta, obs):
    a, b, phi = ellipse(r, obs)
    t = np.asarray(theta) - phi
    return 1.0 / np.sqrt((np.cos(t) / a) ** 2 + (np.sin(t) / b) ** 2)


def p_correct(ref, probe, obs):
    ref, probe = np.asarray(ref, float), np.asarray(probe, float)
    d = np.hypot(*(probe - ref))
    th = np.arctan2(probe[1] - ref[1], probe[0] - ref[0])
    p = 1 / 3 + 2 / 3 * (1 - 2.0 ** (-(d / tau(ref, th, obs)) ** obs["beta"]))
    return obs["lapse"] / 3 + (1 - obs["lapse"]) * p


def threshold_distances(r, obs, n_dir=16, n_mc=None):
    """Distances to the 2/3-correct point along n_dir directions (angles 2 pi k / n_dir), with the lapse included."""
    th = 2 * np.pi * np.arange(n_dir) / n_dir
    # solve lapse/3 + (1 - lapse) p(d) = 2/3 for d: p(d) = (2/3 - lapse/3) / (1 - lapse)
    q = (2 / 3 - obs["lapse"] / 3) / (1 - obs["lapse"])
    k = -np.log2(1 - (q - 1 / 3) * 1.5)
    return th, tau(r, th, obs) * k ** (1 / obs["beta"])
