"""Quick look at data from the task (no model fitting), for any stimulus set.

    python python/analyze.py data/alex            # every *.jsonl in the folder (or list files)

Prints overall, catch-trial and per-session accuracy and the median response time, and plots proportion correct
against the reference-probe distance (box units), separately for probes that differ mostly along the x axis and
mostly along the y axis. Saves the plot next to the data as summary.png.
"""
from __future__ import annotations

import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import data as D  # noqa: E402


def binned(d, c, edges):
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (d >= lo) & (d < hi)
        if m.sum() >= 5:
            p = c[m].mean()
            out.append((np.sqrt(lo * hi), p, np.sqrt(p * (1 - p) / m.sum()), int(m.sum())))
    return np.array(out)


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    files = D.expand(sys.argv[1:])
    headers, T = D.load(sys.argv[1:])
    ref, probe, correct, catch, rt = T["ref"], T["probe"], T["correct"], T["is_catch"], T["rt_ms"]
    d = np.hypot(*(probe - ref).T)
    along_x = np.abs(probe[:, 0] - ref[:, 0]) >= np.abs(probe[:, 1] - ref[:, 1])
    name, version, cond = D.key(headers[0])
    print(f"{name} ({version}), condition: {cond}")
    print(f"{len(files)} files, {len(d)} trials ({catch.sum()} catch)")
    print(f"accuracy: {correct[~catch].mean():.3f} on test trials, "
          f"{correct[catch].mean() if catch.any() else float('nan'):.3f} on catch trials (chance 0.333)")
    print(f"median response time {np.median(rt[~catch]):.0f} ms from image onset")
    for f in sorted(set(T["file"])):
        m = (T["file"] == f) & ~catch
        print(f"  {f}: {m.sum()} trials, {correct[m].mean():.3f} correct")

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    edges = np.geomspace(0.01, 2.5, 12)
    fig, ax = plt.subplots(figsize=(4.6, 3.2))
    ax_x, ax_y = (headers[0].get("stimulus") or {}).get("axes") or ("x", "y")
    for sel, lab, col in [(along_x, f"mostly {ax_x}", "C0"), (~along_x, f"mostly {ax_y}", "C1")]:
        b = binned(d[sel & ~catch], correct[sel & ~catch].astype(float), edges)
        if b.size:
            ax.errorbar(b[:, 0], b[:, 1], b[:, 2], fmt="o-", color=col, label=lab, ms=4, capsize=2)
    ax.axhline(1 / 3, color="0.6", ls=":", lw=1)
    ax.axhline(2 / 3, color="0.6", ls="--", lw=0.8)
    ax.set_xscale("log"); ax.set_ylim(0, 1.02)
    ax.set_xlabel("reference-probe distance (box units)"); ax.set_ylabel("proportion correct")
    if ax.get_legend_handles_labels()[0]:
        ax.legend(frameon=False, fontsize=8)
    else:
        ax.text(0.5, 0.5, "too few trials per distance bin (5 needed)", transform=ax.transAxes, ha="center")
    fig.tight_layout()
    out = os.path.join(os.path.dirname(os.path.abspath(files[0])), "summary.png")
    fig.savefig(out, dpi=150)
    print("wrote", out)


if __name__ == "__main__":
    main()
