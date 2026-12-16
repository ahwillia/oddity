// Trial placement: interleaved per-reference staircases on a low-discrepancy sequence of references.
//
// K references are active at once and shown in turn, so a reference comes back only K trials later. Each has its
// own direction and its own weighted up/down staircase on the reference-probe distance (Kaernbach 1991): after a
// correct answer the distance shrinks by a factor `down`, after an error it grows by down^-(p/(1-p)), which settles
// at p = target_p correct (2/3). Before a reference's first error the steps are larger (`down_first`).
//
// A reference retires once it has at least `min_correct` correct and `min_wrong` wrong answers (it has bracketed its
// threshold), or after `max_trials`; a new reference takes its slot. New references start at the median final
// distance of their `neighbours` nearest retired references (thresholds vary smoothly), or at `alpha` until enough
// references have retired.
//
// References and directions come jointly from a scrambled 3D Sobol sequence over (x, y, angle): positions are spread
// evenly over the box and no position gets the same direction twice. Angles cover [0, pi): a direction and its
// opposite probe the same radius of the threshold ellipse, so each trial steps in whichever of the two has room in
// the box. The scramble (a random digital shift) is seeded by `seed`; `start` is the sequence index of the first
// reference, so a subject's next session can continue the sequence instead of repeating it, and `retired` carries the
// earlier sessions' retired references, so the neighbour starting rule works from the first trial.
//
// Pure JavaScript with no DOM: the app uses it, and python/simulate.py runs the same code.
const Placement = (() => {
  // ---- Sobol sequence, 3 dimensions (direction numbers: Joe & Kuo 2008, dims 1-3) ----
  const BITS = 32;
  function directionNumbers() {
    const V = [];
    V.push(Array.from({ length: BITS }, (_, k) => (1 << (31 - k)) >>> 0));                 // dim 1: van der Corput
    const make = (s, a, m) => {                                                               // primitive polynomial
      const v = new Array(BITS);
      for (let k = 0; k < s; k++) v[k] = (m[k] << (31 - k)) >>> 0;
      for (let k = s; k < BITS; k++) {
        let x = v[k - s] ^ (v[k - s] >>> s);
        for (let j = 1; j < s; j++) if ((a >>> (s - 1 - j)) & 1) x ^= v[k - j];
        v[k] = x >>> 0;
      }
      return v;
    };
    V.push(make(1, 0, [1]));                                                                  // x + 1
    V.push(make(2, 1, [1, 3]));                                                               // x^2 + x + 1
    return V;
  }
  const V = directionNumbers();
  // Point i of the (unscrambled) sequence, i >= 0, as 32-bit integers.
  function sobolInt(i) {
    const out = [0, 0, 0];
    let g = (i ^ (i >>> 1)) >>> 0, k = 0;                                                    // Gray code
    while (g) {
      if (g & 1) for (let d = 0; d < 3; d++) out[d] = (out[d] ^ V[d][k]) >>> 0;
      g >>>= 1; k++;
    }
    return out;
  }
  // Seeded 32-bit PRNG (mulberry32) and a string hash, for the scramble.
  function mulberry32(a) {
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0);
    };
  }
  function hash(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619) >>> 0;
    return h;
  }
  function scrambledSobol(seed) {
    const r = mulberry32(typeof seed === "number" ? seed >>> 0 : hash(String(seed)));
    const shift = [r(), r(), r()];
    return i => sobolInt(i).map((v, d) => ((v ^ shift[d]) >>> 0) / 4294967296);
  }

  // Largest t >= 0 with ref + t * (c, s) inside [-1, 1]^2.
  function rayLimit(rx, ry, c, s) {
    let t = Infinity;
    if (c > 1e-12) t = Math.min(t, (1 - rx) / c);
    if (c < -1e-12) t = Math.min(t, (-1 - rx) / c);
    if (s > 1e-12) t = Math.min(t, (1 - ry) / s);
    if (s < -1e-12) t = Math.min(t, (-1 - ry) / s);
    return Math.max(t, 0);
  }

  const DEFAULTS = {
    K: 50, alpha: 0.3, target_p: 2 / 3, down: 0.8, down_first: 0.6, min_correct: 2, min_wrong: 2, max_trials: 12,
    neighbours: 5, min_retired_for_neighbours: 10, d_min: 0.005, d_max: 2.0,
  };

  class Interleaved {
    // `retired`: { ref, d } of references retired in earlier sessions, so new references start near threshold.
    constructor(opts = {}, seed = 0, start = 0, retired = []) {
      this.o = Object.assign({}, DEFAULTS, opts);
      this.sobol = scrambledSobol(seed);
      this.nextIndex = start;
      this.slots = [];
      this.slot = 0;
      this.retired = retired.slice();          // { ref, d }
      this.byId = new Map();
      for (let k = 0; k < this.o.K; k++) this.slots.push(this._newRef());
    }
    _newRef() {
      const i = this.nextIndex++, [u1, u2, u3] = this.sobol(i);
      const ref = [2 * u1 - 1, 2 * u2 - 1], angle = Math.PI * u3;
      let logd = Math.log(this.o.alpha), source = "alpha";
      if (this.retired.length >= this.o.min_retired_for_neighbours) {
        const near = this.retired.map(r => [Math.hypot(r.ref[0] - ref[0], r.ref[1] - ref[1]), r.d])
                                 .sort((a, b) => a[0] - b[0]).slice(0, this.o.neighbours).map(x => Math.log(x[1]))
                                 .sort((a, b) => a - b);
        const k = near.length;
        logd = k % 2 ? near[(k - 1) / 2] : 0.5 * (near[k / 2 - 1] + near[k / 2]);
        source = "neighbours";
      }
      const r = { id: i, ref, angle, logd, source, n: 0, n_correct: 0, n_wrong: 0, status: "active" };
      this.byId.set(i, r);
      return r;
    }
    // The next trial: { id, ref, probe, angle (the direction used), requested, distance, truncated, source, n }
    next() {
      const r = this.slots[this.slot];
      this.slot = (this.slot + 1) % this.slots.length;
      const req = Math.min(Math.max(Math.exp(r.logd), this.o.d_min), this.o.d_max);
      const c = Math.cos(r.angle), s = Math.sin(r.angle);
      const lf = rayLimit(r.ref[0], r.ref[1], c, s), lb = rayLimit(r.ref[0], r.ref[1], -c, -s);
      const back = lf < req && lb > lf;                         // step the opposite way if that has more room
      const lim = back ? lb : lf, sg = back ? -1 : 1, d = Math.min(req, lim);
      return { id: r.id, ref: r.ref.slice(), probe: [r.ref[0] + sg * d * c, r.ref[1] + sg * d * s],
               angle: back ? r.angle + Math.PI : r.angle, requested: req, distance: d, truncated: d < req - 1e-12,
               source: r.source, n: r.n + 1 };
    }
    // Record the answer to a trial of reference `id` (no effect if it has retired since).
    update(id, correct, trial) {
      const r = this.byId.get(id);
      if (!r || r.status !== "active") return null;
      const o = this.o, first = r.n_wrong === 0, down = first ? o.down_first : o.down;
      r.n++;
      if (correct) { r.n_correct++; r.logd += Math.log(down); }
      else { r.n_wrong++; r.logd -= Math.log(o.down) * o.target_p / (1 - o.target_p); }
      // a truncated trial cannot go further out: keep the staircase within reach
      if (trial && trial.truncated) r.logd = Math.min(r.logd, Math.log(Math.max(trial.distance, o.d_min)));
      r.logd = Math.min(Math.max(r.logd, Math.log(o.d_min)), Math.log(o.d_max));
      const done = (r.n_correct >= o.min_correct && r.n_wrong >= o.min_wrong) || r.n >= o.max_trials;
      if (done) {
        r.status = r.n_correct >= o.min_correct && r.n_wrong >= o.min_wrong ? "bracketed" : "capped";
        if (r.status === "bracketed") this.retired.push({ ref: r.ref, d: Math.exp(r.logd) });
        const k = this.slots.indexOf(r);
        if (k >= 0) this.slots[k] = this._newRef();
      }
      return { status: r.status, logd: r.logd };
    }
    summary() {
      const all = [...this.byId.values()];
      return { next_index: this.nextIndex, n_refs: all.length, active: this.slots.length,
               bracketed: all.filter(r => r.status === "bracketed").length,
               capped: all.filter(r => r.status === "capped").length };
    }
  }

  return { Interleaved, rayLimit, scrambledSobol, sobolInt, DEFAULTS, hash };
})();
if (typeof module !== "undefined") module.exports = Placement;
