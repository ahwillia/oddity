// The three-image odd-one-out task, for any stimulus set. See README.md.
//
// An experiment is a page that loads this core and a stimulus set, then calls Task.start(STIMULUS):
//
//   <script src=".../core/config.js"></script>
//   <script src=".../core/placement.js"></script>
//   <script src=".../core/task.js"></script>
//   <script src="stimulus.js"></script>             <!-- defines window.STIMULUS -->
//   <script>Task.start(window.STIMULUS);</script>
//
// A stimulus set is an object that turns a point (x, y) of a two-dimensional stimulus space, the box [-1, 1]^2,
// into an image. This file does everything else: the screens, the trial loop and its timing, the layout,
// responses, trial placement (core/placement.js), and the data files. Task.check(STIMULUS) tests a set against
// this interface.
//
//   name, version       strings; data are only pooled within one name, version and condition
//   title               shown on the start screen
//   size                image side, in image pixels (may be set by init())
//   axes                [name of x, name of y], for plots; or a function of opt returning them
//   image(xy, k, context, opt) -> { lum | rgb | uniform, log }
//                       the image of point xy for position k (0, 1, 2), in linear light 0 ... 1:
//                       lum: size*size luminances; rgb: 3*size*size values (r, g, b per pixel); uniform: [r, g, b].
//                       log (optional) is saved with the trial.
//   optional:
//   scripts             further files to load, in order, before init() (paths relative to the page)
//   init()              called once when the scripts have loaded (may return a promise)
//   config              overrides of core/config.js
//   options             start-screen menus: [{ id, label, choices: [[value, text], ...], value }]
//   condition(opt)      names the condition (default: the options' values)
//   background(opt)     linear light of the background, a number or [r, g, b] (default: config.background)
//   instructions(opt)   the first sentences on the start screen
//   trial(opt, rng)     whatever the three images of one trial share (e.g. a random seed); passed to image() as
//                       `context` and saved with the trial, so it must be plain data. rng = { rand, randint }.
//   describe(xy, opt)   plain data about a point (e.g. its physical parameters), saved for reference and probe
//   info(opt)           plain data about the stimulus set, saved in the session header
//   fingerprints        { condition name: fingerprint }: if the images made in this browser do not have the
//                       fingerprint given for the current condition, the session cannot start (see "checks")
"use strict";

const Task = (() => {
  const VERSION = "0.6.3";
  const hasDOM = typeof document !== "undefined" && typeof document.getElementById === "function";
  const $ = id => document.getElementById(id);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  // Calls cb(timestamp) on the next display frame. A timer fallback runs it if no frame comes within 50 ms
  // (a background tab, or a headless browser), so a trial can never stall; frame timing is then lost.
  function onFrame(cb) {
    let done = false;
    const run = t => { if (!done) { done = true; cb(t); } };
    requestAnimationFrame(run);
    setTimeout(() => run(now()), 50);
  }
  const nextFrame = () => new Promise(onFrame);
  const show = id => { for (const s of document.querySelectorAll(".screen")) s.classList.toggle("on", s.id === id); };

  // ---------- random numbers for trial structure ----------
  function seed32() { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0]; }
  function rand() { return seed32() / 4294967296; }
  function randint(k) { return Math.floor(rand() * k); }
  const RNG = { rand, randint };

  // ---------- the stimulus set and the settings ----------
  let S = null, C = null, OPT = null, N = 0, AP = null, IL = null, current = null;

  // setup(stimulus, { config, options }): merge the settings (core < stimulus set < overrides) and the options.
  function setup(stimulus, over = {}) {
    for (const k of ["name", "version", "size", "image"])
      if (stimulus[k] == null) throw new Error(`the stimulus set does not define "${k}"`);
    S = stimulus;
    const layers = [window.CORE_CONFIG, S.config || {}, over.config || {}];
    C = Object.assign({}, ...layers);
    if (C.debug) { C.view_ms = null; C.blank_ms = 0; }   // debug mode: the images stay until the answer; no blank between trials
    C.interleaved = Object.assign({}, ...layers.map(l => l.interleaved || {}));
    OPT = {};
    for (const o of S.options || []) {
      const v = over.options && o.id in over.options ? over.options[o.id] : o.value;
      if (!o.choices.some(c => String(c[0]) === String(v))) throw new Error(`option "${o.id}" has no choice "${v}"`);
      OPT[o.id] = o.choices.find(c => String(c[0]) === String(v))[0];
    }
    N = S.size;
    MASK = null;
    AP = C.aperture === "square" ? null : aperture(N, C.aperture_edge_px);
    IL = null;
    return { config: C, options: OPT };
  }

  const axes = () => (typeof S.axes === "function" ? S.axes(OPT) : S.axes) || ["x", "y"];
  // Names the condition: sessions are pooled only within one stimulus set, version and condition.
  function condition() {
    if (S.condition) return S.condition(OPT);
    const parts = Object.entries(OPT).map(([k, v]) => `${k}=${v}`);
    return parts.length ? parts.join(" | ") : "default";
  }

  // ---------- trial placement ----------
  const stateKey = subject => `oddity-placement:${S.name}:${S.version}:${subject}|${condition()}`;
  function startPlacement(subject) {
    const seed = `${S.name}|${subject}|${condition()}`;
    let start = 0, retired = [];
    try {
      const st = JSON.parse(localStorage.getItem(stateKey(subject)) || "{}");
      start = st.next_index || 0; retired = st.retired || [];
    } catch (e) { /* no storage, or an old format: start afresh */ }
    IL = new Placement.Interleaved(C.interleaved, seed, start, retired);
    return { settings: IL.o, seed, start, n_retired_loaded: retired.length };
  }

  // An easy trial (practice or catch): a random reference and direction with the full step. It steps whichever
  // way (the direction or its opposite) has more room, and redraws until the whole step fits inside the box.
  function easyTrial(requested) {
    let ref, angle;
    for (let tries = 0; ; tries++) {
      ref = [2 * rand() - 1, 2 * rand() - 1]; angle = 2 * Math.PI * rand();
      const fwd = Placement.rayLimit(ref[0], ref[1], Math.cos(angle), Math.sin(angle));
      const back = Placement.rayLimit(ref[0], ref[1], -Math.cos(angle), -Math.sin(angle));
      if (back > fwd) angle += Math.PI;
      if (Math.max(fwd, back) >= requested || tries >= 1000) break;
    }
    const distance = Math.min(requested, Placement.rayLimit(ref[0], ref[1], Math.cos(angle), Math.sin(angle)));
    return { ref, probe: [ref[0] + distance * Math.cos(angle), ref[1] + distance * Math.sin(angle)], angle, requested, distance };
  }

  // Plan one trial and make its three images.
  function planTrial(practice = false) {
    const isCatch = !practice && rand() < C.catch_rate;
    const kind = practice ? "practice" : isCatch ? "catch" : "interleaved";
    let il = null, g;
    if (kind === "interleaved") {
      if (!IL) throw new Error("placement has not been started");
      il = IL.next(); g = il;
    } else g = easyTrial(practice ? C.practice_distance : C.catch_distance);
    const odd = 1 + randint(3);
    const points = [1, 2, 3].map(p => (p === odd ? g.probe : g.ref));
    const t0 = now();
    const context = S.trial ? S.trial(OPT, RNG) : null;
    const images = points.map((xy, k) => S.image(xy, k, context, OPT));
    // The pixel values of every frame are worked out now, so that showing a movie only copies bytes.
    const bytes = images.map(im => framesOf(im).map(pixels));
    const movie = images.some(im => im.frames != null)
      ? { n_frames: images.map(im => framesOf(im).length), frame_ms: images.map(im => (im.frames ? im.frame_ms || MOVIE_FRAME_MS : null)) } : null;
    return {
      bytes, movie,
      practice, isCatch, placement: kind, ref: g.ref, probe: g.probe, angle: g.angle, requested: g.requested,
      distance: g.distance, truncated: g.distance < g.requested - 1e-12, odd, context, images, il,
      synth_ms: now() - t0,
    };
  }

  // ---------- display ----------
  // circular aperture: weight 1 inside radius n/2 - edge, raised-cosine taper to 0 at n/2
  function aperture(n, edge) {
    const w = new Float64Array(n * n), c = n / 2 - 0.5, R = n / 2;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const r = Math.hypot(i - c, j - c);
      w[i * n + j] = r <= R - edge ? 1 : r < R ? 0.5 * (1 + Math.cos(Math.PI * (r - (R - edge)) / edge)) : 0;
    }
    return w;
  }
  // linear light (0 ... 1) -> 8-bit pixel value
  const encode = L => Math.round(encodeExact(L));
  // The same curve without rounding, and its inverse: linear light <-> pixel value (0 ... 255, not whole).
  function encodeExact(L) {
    L = Math.min(Math.max(L, 0), 1);
    if (C.gamma === "srgb") return 255 * (L <= 0.0031308 ? 12.92 * L : 1.055 * L ** (1 / 2.4) - 0.055);
    return 255 * L ** (1 / C.gamma);
  }
  function decode(v) {
    v /= 255;
    if (C.gamma === "srgb") return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    return v ** C.gamma;
  }
  // Dithering (config `dither`): a pixel between two 8-bit values takes the higher one where the mask value u is
  // below the share of the way (in linear light) from the lower to the higher, so the average over many pixels
  // is the exact linear light. The mask is fixed: one value per image pixel and channel, the same for every
  // image, so that equal images stay equal pixel for pixel.
  let MASK = null;
  function mask() {
    if (!MASK) { const r = fixedRng(60221023).rand; MASK = new Float64Array(3 * N * N); for (let i = 0; i < MASK.length; i++) MASK[i] = r(); }
    return MASK;
  }
  function encodeDither(L, u) {
    const lo = Math.min(Math.floor(encodeExact(L) + 1e-9), 254), a = decode(lo), b = decode(lo + 1);
    return (Math.min(Math.max(L, 0), 1) - a) > u * (b - a) ? lo + 1 : lo;
  }
  function background() {
    const b = S.background ? S.background(OPT) : C.background;
    return Array.isArray(b) ? b : [b, b, b];
  }
  // The RGBA bytes of an image { lum | rgb | uniform }, faded into the background (in linear light) by the aperture.
  // The kind of an image ("lum", "rgb" or "uniform"), after checking that it has the right number of values.
  function kindOf(im) {
    const kinds = ["lum", "rgb", "uniform"].filter(k => im && im[k] != null);
    if (kinds.length !== 1) throw new Error("an image needs exactly one of lum, rgb or uniform");
    const want = { lum: N * N, rgb: 3 * N * N, uniform: 3 }[kinds[0]];
    if (im[kinds[0]].length !== want) throw new Error(`image.${kinds[0]} has ${im[kinds[0]].length} values, not ${want}`);
    return kinds[0];
  }
  // A movie is an image with `frames`: an array of images of one kind, shown one after another, each for
  // `frame_ms` (default 1000 / 60), starting again from the first after the last. framesOf() gives the frames of
  // an image or movie (a still image is one frame).
  const MOVIE_FRAME_MS = 1000 / 60;
  function framesOf(im) {
    if (!im || im.frames == null) return [im];
    if (!Array.isArray(im.frames) || !im.frames.length) throw new Error("image.frames must be a non-empty array of images");
    if (im.frame_ms != null && !(im.frame_ms > 0)) throw new Error("image.frame_ms must be a positive number");
    return im.frames;
  }
  function pixels(im) {
    const out = new Uint8ClampedArray(4 * N * N), bg = background(), U = C.dither ? mask() : null;
    kindOf(im);
    if (im.lum && bg[0] === bg[1] && bg[1] === bg[2]) {      // grey on grey: the three channels are equal
      for (let i = 0; i < N * N; i++) {
        const L = bg[0] + (AP ? AP[i] : 1) * (im.lum[i] - bg[0]), v = U ? encodeDither(L, U[3 * i]) : encode(L);
        out[4 * i] = out[4 * i + 1] = out[4 * i + 2] = v; out[4 * i + 3] = 255;
      }
      return out;
    }
    for (let i = 0; i < N * N; i++) {
      const w = AP ? AP[i] : 1;
      for (let c = 0; c < 3; c++) {
        const L = im.lum ? im.lum[i] : im.rgb ? im.rgb[3 * i + c] : im.uniform[c];
        const B = bg[c] + w * (L - bg[c]);
        out[4 * i + c] = U ? encodeDither(B, U[3 * i + c]) : encode(B);
      }
      out[4 * i + 3] = 255;
    }
    return out;
  }

  // Image centres (CSS px) relative to fixation (= screen centre).
  function layout() {
    const dpr = window.devicePixelRatio || 1, a = N * C.display_scale / dpr, gap = C.gap_px / dpr;
    if (C.layout === "row") {
      const s = a + gap;
      return { a, centres: [[-s, 0], [0, 0], [s, 0]], w: 2 * s + a, up: a / 2, down: a / 2 };
    }
    const s = AP ? a + gap : (a + gap) * 2 / Math.sqrt(3), R = s / Math.sqrt(3);
    return { a, centres: [[0, -R], [-s / 2, R / 2], [s / 2, R / 2]], w: s + a, up: R + a / 2, down: R / 2 + a / 2 };
  }
  // Positions are rounded to whole device pixels, so that every image pixel covers exactly display_scale x
  // display_scale device pixels whatever the window size or zoom.
  function placeArena() {
    const arena = $("arena"), lay = layout(), dpr = window.devicePixelRatio || 1, snap = v => Math.round(v * dpr) / dpr;
    arena.style.width = `${lay.w}px`; arena.style.height = `${lay.up + lay.down}px`;
    arena.style.left = `${snap(window.innerWidth / 2 - lay.w / 2)}px`; arena.style.top = `${snap(window.innerHeight / 2 - lay.up)}px`;
    [...$("stim").children].forEach((cv, k) => {
      const [cx, cy] = lay.centres[k];
      cv.style.width = cv.style.height = `${lay.a}px`;
      cv.style.left = `${snap(lay.w / 2 + cx - lay.a / 2)}px`; cv.style.top = `${snap(lay.up + cy - lay.a / 2)}px`;
    });
  }
  function makeCanvases() {
    const stim = $("stim"), lay = layout(), side = N * C.display_scale;
    stim.innerHTML = "";
    const canvases = lay.centres.map((centre, k) => {
      const cv = document.createElement("canvas");
      cv.width = side; cv.height = side;
      // Clip the canvas to the disc: the corners of its square would otherwise cover the edge of a neighbouring
      // disc (and take clicks meant for the background).
      if (AP) cv.style.borderRadius = "50%";
      cv.dataset.position = String(k + 1);
      stim.appendChild(cv);
      return cv;
    });
    placeArena();
    return canvases;
  }
  // Draws an image on a canvas: every image pixel becomes a display_scale x display_scale block, written straight
  // into the canvas with putImageData. (Drawing through a second, small canvas and scaling it with drawImage
  // gave images mixed with stale strips of earlier ones in Safari.) The context is asked to keep the canvas in
  // main memory (willReadFrequently), so that no graphics-card copy can fall out of step with it.
  const context = cv => cv.getContext("2d", { willReadFrequently: true });
  const buffers = new WeakMap();                     // one ImageData per canvas, reused (movies draw every frame)
  function draw(cv, im) {                            // im: an image, or its pixels() bytes
    const px = im instanceof Uint8ClampedArray ? im : pixels(im), W = cv.width, sc = Math.round(W / N);
    const ctx = context(cv);
    if (!buffers.has(cv) || buffers.get(cv).width !== W) buffers.set(cv, ctx.createImageData(W, cv.height));
    const id = buffers.get(cv), out = id.data;
    if (sc === 1) out.set(px);
    else for (let y = 0; y < N; y++) {
      const row = 4 * W * sc * y;                    // first byte of the first display row of image row y
      for (let x = 0; x < N; x++) {
        const a = 4 * (y * N + x), r = px[a], g = px[a + 1], b = px[a + 2], al = px[a + 3];
        for (let k = 0, o = row + 4 * sc * x; k < sc; k++, o += 4) { out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = al; }
      }
      for (let k = 1; k < sc; k++) out.copyWithin(row + 4 * W * k, row, row + 4 * W);
    }
    ctx.putImageData(id, 0, 0);
  }
  // The share of a canvas's pixels that differ from the bytes that were drawn on it (null: it cannot be read).
  function mismatch(cv, want) {
    try {
      const sc = Math.round(cv.width / N), got = context(cv).getImageData(0, 0, cv.width, cv.height).data;
      let bad = 0;
      for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
        const a = 4 * (y * cv.width + x), b = 4 * (Math.floor(y / sc) * N + Math.floor(x / sc));
        if (got[a] !== want[b] || got[a + 1] !== want[b + 1] || got[a + 2] !== want[b + 2]) bad++;
      }
      return bad / (cv.width * cv.height);
    } catch (e) { return null; }
  }

  // ---------- data ----------
  const records = [];
  let storageKey = null, storageOK = true, running = false, finished = false, downloaded = false, trialNow = null;
  // Keeps a copy of the session in the browser after every trial, in case the tab is closed before the download.
  function save() {
    try { localStorage.setItem(storageKey, records.map(r => JSON.stringify(r)).join("\n")); return true; }
    catch (e) {
      storageOK = false;
      warn("storage_failed", "The browser could not keep a backup copy of this session (storage is full or blocked). "
                           + "The data exist only in this tab until they are downloaded.");
      return false;
    }
  }
  // A problem during a session: one "warning" line in the data file per kind of problem. Nothing is shown during
  // trials; the break and end screens mention it.
  const warned = new Set();
  function warn(code, message) {
    if (warned.has(code)) return;
    warned.add(code);
    records.push({ type: "warning", code, message, trial: trialNow, timestamp: new Date().toISOString() });
  }
  // Trials as a table: arrays become columns name_1, name_2, ...; nested objects name.key.
  function toCSV(rows) {
    const flat = rows.map(r => {
      const o = {};
      const put = (k, v) => {
        if (Array.isArray(v)) v.forEach((e, i) => put(`${k}_${i + 1}`, e));
        else if (v && typeof v === "object") for (const [kk, vv] of Object.entries(v)) put(`${k}.${kk}`, vv);
        else o[k] = v;
      };
      for (const [k, v] of Object.entries(r)) put(k, v);
      return o;
    });
    const cols = [...new Set(flat.flatMap(Object.keys))];
    const esc = v => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    return [cols.join(","), ...flat.map(o => cols.map(c => esc(o[c])).join(","))].join("\n") + "\n";
  }
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function base() { const h = records[0]; return `${S.name}_${h.subject}_s${h.session}${C.debug ? "_debug" : ""}`; }
  function downloadJSONL() {
    download(`${base()}.jsonl`, records.map(r => JSON.stringify(r)).join("\n") + "\n", "application/x-ndjson");
    if (finished) downloaded = true;
  }
  function downloadCSV() { download(`${base()}.csv`, toCSV(records.filter(r => r.type === "trial")), "text/csv"); }

  // ---------- debug mode ----------
  // A capture of the trial on the screen. For each canvas: the share of its pixels that differ from the values
  // that were computed (0 = the canvas holds exactly what it should, so a wrong-looking image arose after the
  // canvas: the browser's compositing, the display, or the eye). Saves one PNG of the three canvases as laid
  // out, device pixel for device pixel, and logs a "capture" event with the trial's points in the data.
  let nCaptures = 0;
  function capture(tr, label, canvases, at) {
    const dpr = window.devicePixelRatio || 1, n = ++nCaptures;
    const rects = canvases.map(cv => cv.getBoundingClientRect());
    const mism = canvases.map((cv, k) => mismatch(cv, tr.bytes[k][at[k] % tr.bytes[k].length]));
    // the three canvases as laid out, on the background colour
    const L = Math.min(...rects.map(r => r.left)), T = Math.min(...rects.map(r => r.top));
    const R = Math.max(...rects.map(r => r.right)), B = Math.max(...rects.map(r => r.bottom)), m = 16;
    const all = document.createElement("canvas");
    all.width = Math.round((R - L) * dpr) + 2 * m; all.height = Math.round((B - T) * dpr) + 2 * m;
    const ctx = all.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = `rgb(${background().map(encode).join(",")})`; ctx.fillRect(0, 0, all.width, all.height);
    canvases.forEach((cv, k) => ctx.drawImage(cv, Math.round((rects[k].left - L) * dpr) + m, Math.round((rects[k].top - T) * dpr) + m));
    const file = `${base()}_${label}_capture${n}.png`;
    records.push({ type: "event", event: "capture", trial: trialNow, capture: n, timestamp: new Date().toISOString(),
                   readback_mismatch: mism, file, ref_xy: tr.ref, probe_xy: tr.probe, odd_position: tr.odd,
                   images: tr.images.map(im => (im.log === undefined ? null : im.log)),
                   canvas_device_px: rects.map(r => [r.left, r.top, r.width].map(v => Math.round(v * dpr * 100) / 100)) });
    save();
    const known = mism.filter(v => v != null), bad = known.filter(v => v > 0);
    const verdict = known.length < mism.length ? "The canvases could not be read back."
      : bad.length ? `The canvases DIFFER from the computed pixels (${(100 * Math.max(...bad)).toFixed(2)}% of pixels).`
      : "The canvases hold exactly the computed pixels, so if an image looks wrong the cause is after the canvas (browser, display or eye): also take a screenshot or a photo now.";
    return { file, verdict, image: all };
  }
  // During a debug trial: the C key or the Capture button saves the image at once. The line at the bottom then
  // names the file, gives the verdict, and links the image in case the browser did not save it.
  function debugTrial(tr, label, canvases, at, happened) {
    const go = () => {
      happened.add("captured");
      const c = capture(tr, label, canvases, at), status = $("debug-status"), link = $("debug-link");
      status.textContent = `Saved ${c.file}. ${c.verdict}`;
      $("debug-bar").classList.add("flash"); setTimeout(() => $("debug-bar").classList.remove("flash"), 1200);
      c.image.toBlob(blob => {
        if (!blob) { status.textContent = `The image could not be made. ${c.verdict}`; return; }
        const url = URL.createObjectURL(blob);
        link.href = url; link.download = c.file; link.style.display = "";
        const a = document.createElement("a");
        a.href = url; a.download = c.file; document.body.appendChild(a); a.click(); a.remove();
      }, "image/png");
    };
    const onKey = e => { if (e.code === "KeyC" && !e.repeat) { e.preventDefault(); go(); } };
    window.addEventListener("keydown", onKey); $("debug-capture").onclick = go;
    return () => { window.removeEventListener("keydown", onKey); $("debug-capture").onclick = null; };
  }

  // ---------- response ----------
  // Arrow keys point at the images: triangle layout Up = top (1), Left = bottom left (2), Right = bottom right (3);
  // row layout Left = 1, Up or Down = middle (2), Right = 3. The number keys 1-3 also work.
  function keyPosition(code) {
    const arrows = C.layout === "row" ? { ArrowLeft: 1, ArrowUp: 2, ArrowDown: 2, ArrowRight: 3 }
                                      : { ArrowUp: 1, ArrowLeft: 2, ArrowRight: 3 };
    if (code in arrows) return arrows[code];
    const m = /^(?:Digit|Numpad)([123])$/.exec(code);
    return m ? +m[1] : 0;
  }
  function waitResponse(canvases, t0) {              // rt_ms counts from t0 (the images' onset frame)
    return new Promise(resolve => {
      const done = (pos, input) => {
        window.removeEventListener("keydown", onKey);
        canvases.forEach(cv => cv.removeEventListener("click", onClick));
        resolve({ response: pos, rt_ms: now() - t0, response_input: input });
      };
      const onKey = e => {
        if (e.repeat) return;                       // a key held down from the last trial does not answer this one
        const pos = keyPosition(e.code);
        if (pos) { e.preventDefault(); done(pos, e.code); }
      };
      const onClick = e => done(+e.currentTarget.dataset.position, "click");
      window.addEventListener("keydown", onKey);
      canvases.forEach(cv => cv.addEventListener("click", onClick));
    });
  }
  function pause(title, text, button) {
    $("pause-title").textContent = title; $("pause-text").textContent = text;
    $("resume").style.display = button ? "" : "none";
    show("pause");
    return new Promise(r => { $("resume").onclick = () => r(); });
  }

  // The record of a finished trial (everything except the display itself).
  function trialRecord(tr, t, subject, session, answer, ilAfter, flags = []) {
    return {
      type: "trial", subject, session, trial: t, practice: tr.practice, timestamp: new Date().toISOString(),
      condition: condition(), ref_xy: tr.ref, probe_xy: tr.probe, direction_angle: tr.angle,
      requested_distance: tr.requested, distance: tr.distance, truncated: tr.truncated, is_catch: tr.isCatch,
      placement: tr.placement, odd_position: tr.odd, response: answer.response, correct: answer.response === tr.odd,
      rt_ms: answer.rt_ms, response_input: answer.response_input, shown_ms: answer.shown_ms,
      ref_id: tr.il ? tr.il.id : null, ref_trial: tr.il ? tr.il.n : null, ref_start: tr.il ? tr.il.source : null,
      ref_status_after: ilAfter ? ilAfter.status : null,
      stimulus_ref: S.describe ? S.describe(tr.ref, OPT) : null,
      stimulus_probe: S.describe ? S.describe(tr.probe, OPT) : null,
      context: tr.context, images: tr.images.map(im => (im.log === undefined ? null : im.log)),
      synth_ms: tr.synth_ms, flags, movie: tr.movie ? Object.assign({}, tr.movie, answer.movie) : undefined,
    };
  }
  function headerRecord(subject, session) {
    return {
      type: "session", subject, session, started: new Date().toISOString(), core_version: VERSION,
      stimulus: { name: S.name, version: S.version, axes: axes(), size: N, info: S.info ? S.info(OPT) : null },
      options: OPT, condition: condition(), config: C, background: background(), checks: startChecks(),
      user_agent: navigator.userAgent, device_pixel_ratio: window.devicePixelRatio || 1,
      screen: [screen.width, screen.height], window: [window.innerWidth, window.innerHeight],
    };
  }

  // ---------- main loop ----------
  async function run(subject, session, gm = null, size = null) {
    storageKey = `oddity:${S.name}:${subject}:${session}:${Date.now()}`;
    records.length = 0; warned.clear(); storageOK = true; finished = false; downloaded = false; trialNow = null;
    // The display check: in "apply" mode a consistent result replaces the nominal gamma for this session's images.
    if (gm) {
      gm.nominal_gamma = C.gamma; gm.applied = C.gamma_match === "apply" && gm.valid;
      if (gm.applied) C.gamma = gm.gamma;
    }
    records.push(headerRecord(subject, session));
    if (gm) records[0].gamma_match = gm;
    if (size) records[0].card_match = size;
    for (const w of records[0].checks.warnings) warned.add(w.code);     // already in the header: not repeated below
    if (gm && !gm.valid) warn("gamma_match_inconsistent", `The display check gave gamma ${gm.gamma} (spread ${gm.spread}), which is `
      + "implausible or inconsistent between settings" + (C.gamma_match === "apply" ? `, so the nominal gamma ${C.gamma} was used.` : "."));
    if (size && !size.valid) warn("card_match_inconsistent", `The screen size check gave ${size.css_px_per_mm} pixels per mm `
      + `(settings ${size.spread_percent}% apart), which is implausible or inconsistent between settings.`);
    if (gm && !gm.pixel_exact) warn("gamma_match_not_pixel_exact", "The display check's lines were not drawn on whole device pixels "
      + "(browser zoom or display scaling), so its result is unreliable.");
    records[0].placement = startPlacement(subject);
    running = true;
    save();
    const canvases = makeCanvases(), bg = background().map(encode);
    document.body.style.background = `rgb(${bg.join(",")})`;
    // What happens to the window during a trial is noted in that trial's flags, and logged as "event" lines.
    const happened = new Set(); let nEvents = 0;
    const note = (flag, detail) => {
      if (!happened.has(flag) && nEvents++ < 500)
        records.push(Object.assign({ type: "event", event: flag, trial: trialNow, timestamp: new Date().toISOString() }, detail));
      happened.add(flag);
    };
    const onBlur = () => note("blur"), onHide = () => { if (document.hidden) note("hidden"); };
    const onResize = () => {
      placeArena();
      note("resized", { window: [window.innerWidth, window.innerHeight], device_pixel_ratio: window.devicePixelRatio || 1 });
      if (!fits().ok) note("does_not_fit");
    };
    window.addEventListener("blur", onBlur); document.addEventListener("visibilitychange", onHide);
    window.addEventListener("resize", onResize);
    const frame_ms = await measureFrames();
    records[0].display = { frame_ms };
    $("debug-bar").style.display = C.debug ? "" : "none";
    if (frame_ms == null) warn("no_frame_timing", "The browser did not report display frames, so display times are only approximate.");
    const nPrac = C.n_practice || 0, nTot = nPrac + C.n_trials;
    let next = planTrial(nPrac > 0);
    for (let i = 1; i <= nTot; i++) {
      const tr = next, t = tr.practice ? i : i - nPrac;
      current = tr; trialNow = tr.practice ? `practice ${t}` : t;
      if (i === nPrac + 1 && nPrac > 0) await pause("Practice done", "The main experiment starts now. Many trials will be hard: just give your best guess.", true);
      show("trial"); $("stim").style.visibility = "hidden"; $("stim").style.opacity = "1";
      $("progress").textContent = tr.practice ? `practice ${t} / ${nPrac}` : `${t} / ${C.n_trials}`;
      happened.clear();
      if (!fits().ok) happened.add("does_not_fit");
      // Every trial: do the canvases hold what was computed? If not, draw once more; a canvas that is still
      // wrong flags the trial (canvas_mismatch) and warns once.
      let wrong = 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        tr.bytes.forEach((b, k) => draw(canvases[k], b[0]));
        wrong = Math.max(...tr.bytes.map((b, k) => mismatch(canvases[k], b[0]) || 0));
        if (!wrong) break;
      }
      if (wrong) {
        happened.add("canvas_mismatch");
        warn("canvas_mismatch", `On trial ${trialNow} a canvas did not hold the image that was drawn on it `
          + `(${(100 * wrong).toFixed(2)}% of pixels differ). The browser is altering or corrupting canvas images.`);
      }
      if (i === 1) {                                 // once per session: is the display showing what was computed?
        Object.assign(records[0].display, displayCheck(canvases, framesOf(tr.images[0])[0]));
        const d = records[0].display;
        if (!d.pixel_exact) warn("not_pixel_exact", "The images are not drawn on whole device pixels, so the browser is resampling them.");
        if (d.readback === false) warn("readback_mismatch", `The canvas does not hold the pixel values that were computed `
          + `(${(100 * d.readback_mismatch).toFixed(2)}% differ). A privacy setting or extension may be altering canvas data.`);
      }
      await sleep(C.fixation_ms);
      $("stim").style.visibility = "visible";
      const onset = await nextFrame();              // the frame on which the images appear
      // Limited viewing (view_ms): hide the images on the first frame at least view_ms after onset (to within half
      // a frame), using opacity so that the blank stimuli can still be clicked. The answer can come later.
      // Movies: on every display frame each canvas shows the movie frame that is due (frame j from j * frame_ms
      // after onset, to within half a display frame), until the images are hidden or the answer is given.
      // frames_shown counts the changes of frame, frames_skipped the movie frames that were never shown.
      let offset = null, responded = false;
      const mv = tr.movie, at = tr.bytes.map(() => 0), play = { frames_shown: 0, frames_skipped: 0 };
      if (C.view_ms != null || mv) {
        const half = (frame_ms || 17) / 2;
        const tick = time => {
          if (responded) return;
          if (C.view_ms != null && time - onset >= C.view_ms - 8) { $("stim").style.opacity = "0"; offset = time; return; }
          if (mv) tr.bytes.forEach((b, k) => {
            if (b.length < 2) return;
            const j = Math.floor((time - onset + half) / mv.frame_ms[k]);
            if (j > at[k]) {
              if (k === 0) { play.frames_shown++; play.frames_skipped += j - at[k] - 1; }
              at[k] = j; draw(canvases[k], b[j % b.length]);
            }
          });
          onFrame(tick);
        };
        onFrame(tick);
      }
      const endDebug = C.debug ? debugTrial(tr, tr.practice ? `practice${t}` : `trial${t}`, canvases, at, happened) : null;
      const answer = await waitResponse(canvases, onset);
      responded = true;
      if (endDebug) endDebug();
      if (mv) answer.movie = play;
      answer.shown_ms = offset != null ? offset - onset : null;   // null: answered while the images were visible
      const correct = answer.response === tr.odd;
      const ilAfter = tr.il ? IL.update(tr.il.id, correct, tr.il) : null;
      if (tr.il) try {
        localStorage.setItem(stateKey(subject), JSON.stringify({ next_index: IL.nextIndex, retired: IL.retired }));
      } catch (e) { /* no storage */ }
      const flags = [...happened];
      if (answer.shown_ms != null && answer.shown_ms > C.view_ms + 1.5 * (frame_ms || 17)) flags.push("long_display");
      if (tr.synth_ms > C.blank_ms && !C.debug) flags.push("slow_images");
      if (mv && play.frames_skipped > 0) flags.push("skipped_frames");
      if (mv && frame_ms && i === 1) {
        const r = mv.frame_ms.find(v => v != null) / frame_ms;
        if (Math.abs(r - Math.round(r)) > 0.08 || r < 0.9) warn("frame_rate_mismatch", `The movies have a frame every `
          + `${mv.frame_ms.find(v => v != null).toFixed(1)} ms but the display has one every ${frame_ms.toFixed(1)} ms, so the motion is uneven.`);
      }
      records.push(trialRecord(tr, t, subject, session, answer, ilAfter, flags));
      save();
      $("stim").style.visibility = "hidden";
      if (C.feedback || tr.practice) {
        const fix = $("fix"); fix.style.color = correct ? "#1a8f3a" : "#c0392b";
        await sleep(C.feedback_ms); fix.style.color = "";
      }
      const t0 = now();
      if (i < nTot) next = planTrial(i < nPrac);   // make the next images during the blank
      await sleep(Math.max(0, C.blank_ms - (now() - t0)));
      if (!tr.practice && C.break_every && t % C.break_every === 0 && t < C.n_trials)
        await pause("Break", `${t} of ${C.n_trials} trials done. Rest, then continue.${problemNote()}`, true);
    }
    current = null; trialNow = null;
    window.removeEventListener("blur", onBlur); document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("resize", onResize);
    records.push(Object.assign({ type: "placement_summary" }, IL.summary()));
    const trials = records.filter(r => r.type === "trial"), counts = {};
    for (const r of trials) for (const f of r.flags) counts[f] = (counts[f] || 0) + 1;
    records.push({ type: "session_end", finished: new Date().toISOString(), n_trials: trials.length,
                   n_flagged: trials.filter(r => r.flags.length).length, flags: counts,
                   warnings: records.filter(r => r.type === "warning").map(r => r.code), storage_ok: storageOK });
    save();
    running = false; finished = true;
    await pause("Done", `Thank you! Please download the data.${problemNote()}`, false);
  }
  // A line for the break and end screens, if anything was flagged.
  function problemNote() {
    const n = records.filter(r => r.type === "trial" && r.flags.length).length;
    const w = records.filter(r => r.type === "warning").map(r => r.message);
    const parts = [];
    if (n) parts.push(`${n} trial${n === 1 ? " was" : "s were"} flagged (for example the window lost focus or was resized)`);
    if (w.length) parts.push(w.join(" "));
    return parts.length ? `\n\nNote for the experimenter: ${parts.join(". ")}` : "";
  }

  // ---------- checks ----------
  // A fixed random stream, so that the fingerprint's trial contexts are the same every time.
  function fixedRng(seed) {
    let a = seed >>> 0;
    const r = () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return { rand: r, randint: k => Math.floor(r() * k) };
  }
  const FINGERPRINT_POINTS = [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1], [0.5, -0.25]];
  const values = im => im[kindOf(im)];
  // Do two lists of frames hold the same values (NaN counted as equal to NaN)?
  function same(a, b) {
    if (a.length !== b.length) return false;
    for (let f = 0; f < a.length; f++) {
      const u = a[f], v = b[f];
      if (u.length !== v.length) return false;
      for (let j = 0; j < u.length; j++) if (u[j] !== v[j] && !(u[j] !== u[j] && v[j] !== v[j])) return false;
    }
    return true;
  }
  // The fingerprint of the stimulus set in the current condition: a hash of the images (linear light, rounded to
  // 16 bits) of six fixed points, with trial contexts from a fixed random stream. It changes if the set's code or
  // data change, and it does not depend on the display settings. Also returns the time per image and whether
  // image() gives the same image when called twice with the same arguments.
  function fingerprint() {
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9, ms = 0, repeatable = true;
    const add = b => { h1 = Math.imul(h1 ^ b, 16777619) >>> 0; h2 = Math.imul((h2 ^ b) + 0x7f4a7c15, 2246822519) >>> 0; };
    const add16 = v => { const q = Math.round(Math.min(Math.max(v, 0), 1) * 65535) || 0; add(q & 255); add(q >>> 8); };
    const rng = fixedRng(20260101);
    add16(N / 65535);
    FINGERPRINT_POINTS.forEach((xy, i) => {
      const context = S.trial ? S.trial(OPT, rng) : null;
      const t0 = now(), im = S.image(xy, i % 3, context, OPT), fr = framesOf(im).map(values);
      ms += now() - t0;
      if (im.frames) { add(4); add16(fr.length / 65535); add16((im.frame_ms || MOVIE_FRAME_MS) / 1000); }
      for (const v of fr) {
        add(v.length === 3 ? 1 : v.length === N * N ? 2 : 3);
        for (let j = 0; j < v.length; j++) add16(v[j]);
      }
      if (i === 0 && !same(fr, framesOf(S.image(xy, i % 3, context, OPT)).map(values))) repeatable = false;
    });
    if (S.background) background().forEach(add16);
    const hex = h => h.toString(16).padStart(8, "0");
    return { fingerprint: hex(h1) + hex(h2), image_ms: ms / FINGERPRINT_POINTS.length, repeatable };
  }
  function fits() {
    const lay = layout(), need = [Math.ceil(lay.w), Math.ceil(2 * Math.max(lay.up, lay.down))];
    return { ok: need[0] <= window.innerWidth && need[1] <= window.innerHeight, need };
  }
  function storageWorks() {
    try { localStorage.setItem("oddity:test", "1"); localStorage.removeItem("oddity:test"); return true; } catch (e) { return false; }
  }
  // The checks made on the start screen and saved in the session header: { ..., warnings: [{ code, message,
  // blocks }] }. A warning with blocks: true keeps the session from starting.
  let fpCache = { key: null, value: null };
  function startChecks() {
    const key = `${S.name}|${S.version}|${condition()}`;
    if (fpCache.key !== key) fpCache = { key, value: fingerprint() };
    const fp = fpCache.value, expected = (S.fingerprints || {})[condition()] || null, fit = fits(), storage = storageWorks();
    const zoom = window.visualViewport ? window.visualViewport.scale : 1, warnings = [];
    const add = (code, message, blocks = false) => warnings.push({ code, message, blocks });
    if (expected && expected !== fp.fingerprint)
      add("fingerprint_mismatch", `The stimuli are not the ones this experiment was set up with (fingerprint ${fp.fingerprint}, `
        + `expected ${expected}). A stimulus file may be damaged, out of date, or changed without updating the fingerprint.`,
        C.fingerprint_mismatch !== "warn");
    if (!fp.repeatable) add("not_repeatable", "The stimulus set gives a different image each time it is asked for the same one, "
      + "so trials cannot be reproduced from the data file. Any randomness should come from trial().");
    if (3 * fp.image_ms > C.blank_ms) add("slow_images", `Making a trial's images takes about ${Math.round(3 * fp.image_ms)} ms, `
      + `longer than the ${C.blank_ms} ms gap between trials, so trials will run slower than set.`);
    if (!fit.ok) add("does_not_fit", `The images need ${fit.need[0]}×${fit.need[1]} px but the window is `
      + `${window.innerWidth}×${window.innerHeight}. Make the window larger or go full screen.`);
    if (Math.abs(zoom - 1) > 0.01) add("zoomed", "The page is zoomed in (pinch zoom). Zoom out fully so that the images are shown at their true size.");
    if (!storage) add("no_storage", "This browser will not keep a backup copy of the session. Download the data before closing the tab.");
    return { fingerprint: fp.fingerprint, fingerprint_expected: expected, repeatable: fp.repeatable,
             image_ms: Math.round(fp.image_ms * 100) / 100, fits: fit.ok, needs: fit.need, storage,
             visual_viewport_scale: zoom, warnings };
  }
  // Median time between display frames (ms), or null if the browser reports too few frames.
  function measureFrames(n = 30, limit = 1500) {
    return new Promise(resolve => {
      const times = [];
      const finish = () => {
        if (times.length < 10) return resolve(null);
        const d = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
        resolve(Math.round(d[Math.floor(d.length / 2)] * 100) / 100);
      };
      const timer = setTimeout(finish, limit);
      const step = t => { times.push(t); if (times.length > n) { clearTimeout(timer); finish(); } else requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }
  // Is canvas 0, on which `im` was just drawn, showing it exactly? pixel_exact: every canvas sits on whole device
  // pixels at its true size. readback: the canvas holds the computed pixel values (null if it cannot be read).
  function displayCheck(canvases, im) {
    const dpr = window.devicePixelRatio || 1, whole = v => Math.abs(v - Math.round(v)) < 0.02;
    const rects = canvases.map(cv => cv.getBoundingClientRect());
    const pixel_exact = rects.every((r, k) => whole(r.left * dpr) && whole(r.top * dpr)
      && Math.abs(r.width * dpr - canvases[k].width) < 0.02 && Math.abs(r.height * dpr - canvases[k].height) < 0.02);
    const readback_mismatch = mismatch(canvases[0], pixels(im)), readback = readback_mismatch == null ? null : readback_mismatch === 0;
    return { pixel_exact, readback, readback_mismatch, device_pixel_ratio: dpr,
             canvas_device_px: rects.map(r => [r.left, r.top, r.width].map(v => Math.round(v * dpr * 100) / 100)) };
  }

  // ---------- display check: gamma by brightness matching ----------
  // A fine pattern of alternating light and dark lines has a known physical average, whatever the display's
  // gamma. The pattern fills the window, and the observer sets a plain square in it to the same brightness, and the pixel value they choose gives one
  // point of the display's transfer curve: level = (value / 255)^gamma, with level the share of the way from
  // black to white. A black level above zero does not change this.
  const round3 = v => (v == null || !isFinite(v) ? null : Math.round(v * 1000) / 1000);
  // settings: [{ level, value }]. gamma: least squares on log level = gamma log(value / 255) over all settings.
  // spread: SD of the single-setting gammas. valid: a plausible gamma, consistent settings, none at the limits.
  function gammaSummary(settings) {
    const ok = settings.filter(s => s.value > 1 && s.value < 254);
    let sxy = 0, sxx = 0;
    const single = ok.map(s => { const x = Math.log(s.value / 255), y = Math.log(s.level); sxy += x * y; sxx += x * x; return y / x; });
    const gamma = sxx > 0 ? sxy / sxx : null, by = {};
    ok.forEach((s, i) => (by[s.level] = by[s.level] || []).push(single[i]));
    const mean = a => a.reduce((p, q) => p + q, 0) / a.length;
    const spread = single.length > 1 ? Math.sqrt(mean(single.map(g => (g - mean(single)) ** 2)) * single.length / (single.length - 1)) : null;
    const gamma_by_level = {};
    for (const k of Object.keys(by)) gamma_by_level[k] = round3(mean(by[k]));
    return { gamma: round3(gamma), gamma_by_level, spread: round3(spread), n_used: ok.length,
             valid: gamma != null && ok.length === settings.length && gamma >= 1.2 && gamma <= 3.2 && (spread == null || spread <= 0.25) };
  }
  // The two line values of a setting at `level`, given the pixel value matched to 0.5 so far.
  function gammaLines(level, half) {
    if (level === 0.5) return [0, 255];
    if (level === 0.25) return [0, half];
    if (level === 0.75) return [half, 255];
    throw new Error(`gamma_match_levels: ${level} is not 0.25, 0.5 or 0.75`);
  }
  const gammaKey = () => `oddity-gamma:${screen.width}x${screen.height}@${window.devicePixelRatio || 1}`;
  function storedGamma() {
    try {
      const old = JSON.parse(localStorage.getItem(gammaKey()));
      if (old && C.gamma_match_reuse_hours > 0 && Date.now() - Date.parse(old.time) < C.gamma_match_reuse_hours * 3.6e6) return old;
    } catch (e) { /* no storage, or nothing stored */ }
    return null;
  }
  // Run the check (or reuse a recent one) and return its result, which goes into the session header.
  function gammaMatch() {
    const old = storedGamma();
    if (old) return Promise.resolve(Object.assign(old, { reused: true, mode: C.gamma_match }));
    return new Promise(resolve => {
      const levels = C.gamma_match_levels, settings = [], cv = $("gm-canvas"), bg = $("gm-bg"), slider = $("gm-slider");
      const dpr = window.devicePixelRatio || 1, P = 2 * Math.round(100 * dpr);      // the plain square, in device pixels
      cv.width = cv.height = P; cv.style.width = cv.style.height = `${P / dpr}px`;
      const ctx = cv.getContext("2d"), tile = document.createElement("canvas");
      tile.width = 1; tile.height = 2;
      let i = 0, low = 0, high = 255, first = 0, t0 = 0, exact = true;
      const paint = () => { const v = +slider.value; ctx.fillStyle = `rgb(${v},${v},${v})`; ctx.fillRect(0, 0, P, P); };
      // The whole window is filled with the lines: rows of device pixels that alternate between `high` and `low`.
      const surround = () => {
        const W = Math.round(window.innerWidth * dpr), H = Math.round(window.innerHeight * dpr);
        bg.width = W; bg.height = H; bg.style.width = `${W / dpr}px`; bg.style.height = `${H / dpr}px`;
        const t = tile.getContext("2d"), d = t.createImageData(1, 2);
        d.data.set([high, high, high, 255, low, low, low, 255]); t.putImageData(d, 0, 0);
        const b = bg.getContext("2d");
        b.imageSmoothingEnabled = false; b.fillStyle = b.createPattern(tile, "repeat"); b.fillRect(0, 0, W, H);
      };
      // Each line must be exactly one row of device pixels: check the surround's size, and move the square onto
      // whole pixels.
      const snap = () => {
        cv.style.transform = "";
        const r = cv.getBoundingClientRect(), fx = Math.round(r.left * dpr) / dpr - r.left, fy = Math.round(r.top * dpr) / dpr - r.top;
        cv.style.transform = `translate(${fx}px, ${fy}px)`;
        const q = cv.getBoundingClientRect(), s = bg.getBoundingClientRect(), whole = v => Math.abs(v - Math.round(v)) < 0.02;
        return whole(q.left * dpr) && whole(q.top * dpr) && Math.abs(q.width * dpr - P) < 0.02 && Math.abs(q.height * dpr - P) < 0.02
          && whole(s.left * dpr) && whole(s.top * dpr) && Math.abs(s.width * dpr - bg.width) < 0.02 && Math.abs(s.height * dpr - bg.height) < 0.02;
      };
      const next = () => {
        const half = settings.filter(s => s.level === 0.5).map(s => s.value).sort((a, b) => a - b);
        [low, high] = gammaLines(levels[i], half.length ? half[Math.floor(half.length / 2)] : 186);
        first = 30 + randint(196); slider.value = first; t0 = now();
        $("gamma").dataset.low = low; $("gamma").dataset.high = high; $("gamma").dataset.level = levels[i];
        $("gm-count").textContent = `${i + 1} of ${levels.length}`;
        surround(); paint(); exact = snap() && exact;
      };
      const done = () => {
        if (i >= levels.length) return;                       // a second click after the last setting
        settings.push({ level: levels[i], low, high, start: first, value: +slider.value, ms: Math.round(now() - t0) });
        if (++i < levels.length) return next();
        window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", onResize);
        $("gm-ok").onclick = null; slider.oninput = null;
        const result = Object.assign({ mode: C.gamma_match, time: new Date().toISOString(), reused: false, settings,
                                       pixel_exact: exact, device_pixel_ratio: dpr, patch_device_px: P,
                                       surround_device_px: [bg.width, bg.height],
                                       visual_viewport_scale: window.visualViewport ? window.visualViewport.scale : 1 },
                                     gammaSummary(settings));
        try { localStorage.setItem(gammaKey(), JSON.stringify(result)); } catch (e) { /* not kept for later sessions */ }
        resolve(result);
      };
      const onKey = e => {
        const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.code];
        if (step) { e.preventDefault(); slider.value = +slider.value + step * (e.shiftKey ? 10 : 1); paint(); }
        else if (e.code === "Enter" || e.code === "NumpadEnter") { e.preventDefault(); done(); }
      };
      const onResize = () => { surround(); exact = snap() && exact; };
      slider.oninput = paint; $("gm-ok").onclick = done;
      window.addEventListener("keydown", onKey, true); window.addEventListener("resize", onResize);
      show("gamma");
      next();
    });
  }

  // ---------- display check: the screen's size, by matching a rectangle to a bank card ----------
  const CARD_MM = [85.60, 53.98];                             // ISO/IEC 7810 ID-1: credit, bank and most ID cards
  // widths: the rectangle's width (CSS px) at each setting. valid: the settings agree to 3% and the result is a
  // plausible screen (2 to 10 CSS px per mm).
  function cardSummary(widths, dpr = 1) {
    const w = widths.reduce((p, q) => p + q, 0) / widths.length, per = w / CARD_MM[0];
    const spread = widths.length > 1 ? 100 * (Math.max(...widths) - Math.min(...widths)) / w : null;
    return { width_css_px: round3(w), css_px_per_mm: round3(per), device_px_per_mm: round3(per * dpr), spread_percent: round3(spread),
             valid: per >= 2 && per <= 10 && (spread == null || spread <= 3) };
  }
  const cardKey = () => `oddity-card:${screen.width}x${screen.height}`;
  function storedCard() {
    try {
      const old = JSON.parse(localStorage.getItem(cardKey()));
      if (old && C.card_match_reuse_days > 0 && Date.now() - Date.parse(old.time) < C.card_match_reuse_days * 8.64e7) return old;
    } catch (e) { /* no storage, or nothing stored */ }
    return null;
  }
  // What a card check says about this session's display: the browser's zoom changes CSS pixels but not device
  // pixels, so a reused check is carried over in device pixels per millimetre.
  function cardResult(r, reused) {
    const dpr = window.devicePixelRatio || 1, css = r.device_px_per_mm / dpr;
    return Object.assign({}, r, { reused, mode: C.card_match, css_px_per_mm: round3(css), device_pixel_ratio: dpr,
      screen_mm: [Math.round(screen.width / css), Math.round(screen.height / css)],
      image_mm: round3(N * C.display_scale / r.device_px_per_mm) });
  }
  function cardMatch() {
    const old = storedCard();
    if (old) return Promise.resolve(cardResult(old, true));
    return new Promise(resolve => {
      const n = C.card_match_settings, settings = [], rect = $("cm-rect"), slider = $("cm-slider"), dpr = window.devicePixelRatio || 1;
      let i = 0, first = 0, t0 = 0;
      const paint = () => { const w = +slider.value; rect.style.width = `${w}px`; rect.style.height = `${w * CARD_MM[1] / CARD_MM[0]}px`; };
      const next = () => {
        first = 240 + randint(240); slider.value = first; t0 = now();
        $("cm-count").textContent = `${i + 1} of ${n}`;
        paint();
      };
      const done = () => {
        if (i >= n) return;                                   // a second click after the last setting
        settings.push({ start: first, width_css_px: +slider.value, ms: Math.round(now() - t0) });
        if (++i < n) return next();
        window.removeEventListener("keydown", onKey, true);
        $("cm-ok").onclick = null; slider.oninput = null;
        const result = Object.assign({ time: new Date().toISOString(), settings, card_mm: CARD_MM, measured_at_device_pixel_ratio: dpr,
                                       visual_viewport_scale: window.visualViewport ? window.visualViewport.scale : 1,
                                       screen_css_px: [screen.width, screen.height] },
                                     cardSummary(settings.map(s => s.width_css_px), dpr));
        try { localStorage.setItem(cardKey(), JSON.stringify(result)); } catch (e) { /* not kept for later sessions */ }
        resolve(cardResult(result, false));
      };
      const onKey = e => {
        const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.code];
        if (step) { e.preventDefault(); slider.value = +slider.value + step * (e.shiftKey ? 10 : 0.5); paint(); }
        else if (e.code === "Enter" || e.code === "NumpadEnter") { e.preventDefault(); done(); }
      };
      slider.oninput = paint; $("cm-ok").onclick = done;
      window.addEventListener("keydown", onKey, true);
      show("card");
      next();
    });
  }

  // ---------- start screen ----------
  function refreshStart() {
    $("title").textContent = S.title || S.name;
    const what = S.instructions ? S.instructions(OPT)
      : "On each trial you will see three images. Two of them are the same and one is different.";
    $("task-text").textContent = what;
    $("keys").textContent = C.layout === "row" ? "the left, up or right arrow key (left, middle, right image)"
                                               : "the up, left or right arrow key (top, bottom left, bottom right image)";
    const checks = startChecks();
    $("meta").textContent = `${S.name} (${S.version}) · condition: ${condition()} · ${C.n_trials} trials · ${N}px images × `
      + `${C.display_scale} device px · view ${C.view_ms} ms · gamma ${C.gamma} · core ${VERSION} · fingerprint ${checks.fingerprint}`
      + (checks.fingerprint_expected ? " (as expected)" : "") + (C.gamma_match ? ` · display check: ${C.gamma_match}` : "")
      + (C.card_match ? ` · size check: ${C.card_match}` : "") + extraMeta;
    const size = C.card_match ? storedCard() : null;
    $("cm-status").style.display = size ? "" : "none";
    if (size) $("cm-text").textContent = `Screen size check made ${Math.round((Date.now() - Date.parse(size.time)) / 8.64e7)} days ago `
      + `(${size.device_px_per_mm} device pixels per mm${size.valid ? "" : ", not consistent"}) will be reused. `;
    const kept = C.gamma_match ? storedGamma() : null;
    $("gm-status").style.display = kept ? "" : "none";
    if (kept) $("gm-text").textContent = `Display check made ${Math.round((Date.now() - Date.parse(kept.time)) / 6e4)} min ago `
      + `(gamma ${kept.gamma}${kept.valid ? "" : ", not consistent"}) will be reused. `;
    // Warnings are listed where they can still be acted on; one that blocks keeps Start disabled.
    const box = $("warnings"), blocked = checks.warnings.some(w => w.blocks);
    box.innerHTML = "";
    for (const w of checks.warnings) {
      const p = document.createElement("p"); p.textContent = (w.blocks ? "Cannot start: " : "Warning: ") + w.message;
      if (w.blocks) p.className = "blocks";
      box.appendChild(p);
    }
    box.style.display = checks.warnings.length ? "" : "none";
    if (ready) $("go").disabled = blocked;
  }
  let ready = false, extraMeta = "";
  function buildStart(params) {
    const box = $("choices");
    for (const o of S.options || []) {
      const lab = document.createElement("label"), sel = document.createElement("select");
      lab.textContent = `${o.label || o.id} `;
      for (const [value, text] of o.choices) {
        const op = document.createElement("option"); op.value = String(value); op.textContent = text ?? String(value); sel.appendChild(op);
      }
      sel.value = String(OPT[o.id]); sel.id = `opt-${o.id}`;
      sel.onchange = () => { OPT[o.id] = o.choices.find(c => String(c[0]) === sel.value)[0]; refreshStart(); };
      lab.appendChild(sel); box.appendChild(lab);
    }
    const lab = document.createElement("label"), inp = document.createElement("input");
    lab.textContent = "Trials "; inp.type = "number"; inp.min = "1"; inp.step = "1"; inp.id = "opt-trials"; inp.style.width = "90px";
    inp.value = C.n_trials;
    inp.onchange = () => { const n = parseInt(inp.value, 10); if (n > 0) C.n_trials = n; refreshStart(); };
    lab.appendChild(inp); box.appendChild(lab);
    if (params.get("subject")) $("subject").value = params.get("subject");
    if (params.get("session")) $("session").value = params.get("session");
    if (params.get("lock")) box.style.display = "none";      // a link for participants: the condition cannot be changed
    for (const b of document.querySelectorAll(".dl-jsonl")) b.onclick = downloadJSONL;
    for (const b of document.querySelectorAll(".dl-csv")) b.onclick = downloadCSV;
    $("gm-redo").onclick = () => { try { localStorage.removeItem(gammaKey()); } catch (e) { /* nothing kept */ } refreshStart(); };
    $("cm-redo").onclick = () => { try { localStorage.removeItem(cardKey()); } catch (e) { /* nothing kept */ } refreshStart(); };
    ready = true; $("go").textContent = "Start";
    refreshStart();
    window.addEventListener("resize", () => { if ($("start").classList.contains("on")) refreshStart(); });
    // Closing the tab during a session, or before the data are downloaded, asks for confirmation.
    window.addEventListener("beforeunload", e => {
      if (C.confirm_close !== false && (running || (finished && !downloaded))) { e.preventDefault(); e.returnValue = ""; }
    });
    $("go").onclick = async () => {
      const subject = $("subject").value.trim(), session = $("session").value.trim();
      if (!subject) { $("subject").focus(); return; }
      if (startChecks().warnings.some(w => w.blocks)) { refreshStart(); return; }
      const size = C.card_match ? await cardMatch() : null;
      run(subject, session, C.gamma_match ? await gammaMatch() : null, size);
    };
  }

  // ---------- loading ----------
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(`could not load ${src}`));
      document.head.appendChild(s);
    });
  }
  // ---------- the screens ----------
  const CSS = `
  html, body { margin: 0; height: 100%; }
  body { background: #bcbcbc; color: #111; font: 16px/1.45 system-ui, sans-serif; overflow: hidden; }
  .screen { position: absolute; inset: 0; display: none; align-items: center; flex-direction: column; overflow: auto; }
  .screen.on { display: flex; }
  .panel { max-width: 620px; margin: auto; padding: 24px 28px; background: rgba(255,255,255,0.85); border-radius: 8px; }
  .panel label { display: block; margin: 10px 0 4px; }
  .panel input { font: inherit; padding: 4px 6px; width: 240px; }
  .panel select { font: inherit; padding: 3px 4px; }
  button { font: inherit; padding: 6px 14px; margin: 12px 8px 0 0; cursor: pointer; }
  #arena { position: absolute; }
  #stim { position: absolute; inset: 0; }
  #stim canvas { position: absolute; display: block; image-rendering: pixelated; cursor: pointer; }
  #cm-box { position: relative; flex: none; width: min(760px, 92vw); height: 450px; margin: auto auto 24px; }
  #cm-rect { position: absolute; left: 0; bottom: 0; box-sizing: border-box; border: 2px solid #111; border-radius: 3.7% / 5.9%;
             background: #e9e9e9; }
  #cm-panel { margin: 0 auto auto; }
  #gm-bg { position: fixed; left: 0; top: 0; image-rendering: pixelated; }
  #gm-canvas { position: relative; display: block; flex: none; margin: auto auto 60px; image-rendering: pixelated; }
  #gm-panel { position: relative; margin: 0 auto auto; background: #f2f2f2; }
  #fix { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); font: 32px monospace; line-height: 1;
         color: #111; user-select: none; pointer-events: none; z-index: 1; }
  #progress { position: absolute; bottom: 8px; right: 12px; font-size: 12px; opacity: 0.5; }
  #debug-bar { position: absolute; bottom: 8px; left: 12px; right: 140px; font-size: 13px; padding: 4px 8px; border-radius: 4px;
               color: #111; background: rgba(255, 255, 255, 0.35); transition: background 0.3s; }
  #debug-bar.flash { background: #ffe680; }
  #debug-status { font-weight: 600; }
  #debug-bar button { font-size: 12px; padding: 1px 8px; }
  .small { font-size: 13px; opacity: 0.75; }
  #meta, #pause-text { white-space: pre-wrap; }
  #warnings { margin-top: 12px; padding: 2px 12px; border-radius: 6px; background: #fff3cd; border: 1px solid #e0c36a; font-size: 14px; }
  #warnings p { margin: 8px 0; }
  #warnings p.blocks { color: #a11; font-weight: 600; }`;
  const HTML = `
  <div id="start" class="screen on"><div class="panel">
    <h2 style="margin-top:0" id="title">Odd-one-out</h2>
    <p><span id="task-text"></span> Choose the odd one by clicking it or pressing <span id="keys">an arrow key</span>.
       Keep your eyes on the central cross throughout each trial.
       The first few trials are practice and are easy. Many later trials will be hard: just give your best guess.</p>
    <label>Subject <input id="subject" autocomplete="off"></label>
    <label>Session <input id="session" value="1" autocomplete="off"></label>
    <fieldset id="choices" style="margin-top:14px; border:1px solid #bbb; border-radius:6px; padding:6px 12px 10px">
      <legend class="small">Condition (saved with the data)</legend>
    </fieldset>
    <div id="warnings" style="display:none"></div>
    <p class="small" id="cm-status" style="display:none"><span id="cm-text"></span><button id="cm-redo" style="margin:0; padding:1px 8px">Repeat it</button></p>
    <p class="small" id="gm-status" style="display:none"><span id="gm-text"></span><button id="gm-redo" style="margin:0; padding:1px 8px">Repeat it</button></p>
    <button id="go" disabled>Loading…</button>
    <p class="small" id="meta"></p>
  </div></div>
  <div id="card" class="screen">
    <div id="cm-box"><div id="cm-rect"></div></div>
    <div class="panel" id="cm-panel">
      <h3 style="margin-top:0">Screen size check <span class="small" id="cm-count"></span></h3>
      <p>Hold a credit card, bank card or ID card flat against the screen, with its bottom left corner on the bottom
         left corner of the rectangle above. Make the <b>rectangle exactly the size of the card</b>: drag the slider or
         press the up and down arrow keys (hold Shift for larger steps). Press Enter or the button when it is.</p>
      <input id="cm-slider" type="range" min="150" max="700" step="0.5" style="width:100%; padding:0">
      <button id="cm-ok">Same size</button>
    </div>
  </div>
  <div id="gamma" class="screen">
    <canvas id="gm-bg"></canvas>
    <canvas id="gm-canvas"></canvas>
    <div class="panel" id="gm-panel">
      <h3 style="margin-top:0">Display check <span class="small" id="gm-count"></span></h3>
      <p>Make the <b>square above as bright as the background around it</b>, so that it blends in and seems to
         disappear: drag the slider or press the up and down arrow keys (hold Shift for larger steps). Press Enter or
         the button when it matches.</p>
      <input id="gm-slider" type="range" min="1" max="254" step="1" style="width:100%; padding:0">
      <button id="gm-ok">It matches</button>
    </div>
  </div>
  <div id="trial" class="screen"><div id="arena"><div id="stim"></div></div><div id="fix">+</div></div>
  <div id="pause" class="screen"><div class="panel">
    <h3 style="margin-top:0" id="pause-title">Break</h3>
    <p id="pause-text"></p>
    <button id="resume">Continue</button>
    <button class="dl-jsonl">Download JSONL</button>
    <button class="dl-csv">Download CSV</button>
  </div></div>
  <div id="progress"></div>
  <div id="debug-bar" style="display:none"><b>Debug mode.</b> The images stay until you answer, with no pause between trials.
    If one looks wrong, press <b>C</b> or <button id="debug-capture">Capture</button> before answering.
    <span id="debug-status"></span> <a id="debug-link" style="display:none" target="_blank">Open the image</a></div>`;
  function mount() {
    if ($("start")) return;
    const style = document.createElement("style"); style.textContent = CSS; document.head.appendChild(style);
    document.body.insertAdjacentHTML("beforeend", HTML);
  }

  // Task.start(stimulus[, { config, options }]): build the screens, load the set's files and show the start screen.
  // The page address can preset things: ?<option id>=<value>&trials=N&subject=...&session=...&lock=1&check=1
  // and &gamma_match=log|apply|off, &card_match=log|off
  async function start(stimulus, over = {}) {
    if (!document.body) await new Promise(r => document.addEventListener("DOMContentLoaded", r, { once: true }));
    mount();
    const params = new URLSearchParams(location.search);
    try {
      if (!stimulus) throw new Error("Task.start() needs a stimulus set (is window.STIMULUS defined?)");
      for (const f of stimulus.scripts || []) await loadScript(f);
      if (stimulus.init) await stimulus.init();
      const options = Object.assign({}, over.options), config = Object.assign({}, over.config);
      for (const o of stimulus.options || []) if (params.has(o.id)) options[o.id] = params.get(o.id);
      if (parseInt(params.get("trials"), 10) > 0) config.n_trials = parseInt(params.get("trials"), 10);
      const gmParam = params.get("gamma_match");
      if (gmParam === "log" || gmParam === "apply") config.gamma_match = gmParam;
      if (gmParam === "off") config.gamma_match = false;
      if (params.get("card_match") === "log") config.card_match = "log";
      if (params.get("card_match") === "off") config.card_match = false;
      if (params.get("debug")) config.debug = true;
      const report = params.get("check") ? check(stimulus) : null;       // ?check=1: test the set first
      setup(stimulus, { options, config });
      if (!document.title) document.title = S.title || S.name;
      buildStart(params);
      if (report) {
        extraMeta = `\n\nInterface check (${report.combinations} option combinations): `
          + (report.ok ? "passed." : `${report.problems.length} problem(s):\n- ${report.problems.join("\n- ")}`)
          + `\n\nFingerprints, to paste into the stimulus set:\nfingerprints: ${JSON.stringify(report.fingerprints, null, 1)}`;
        refreshStart();
      }
    } catch (e) {
      $("go").textContent = "Could not start";
      $("meta").textContent = String(e.message || e);
      throw e;
    }
  }

  // ---------- checking a stimulus set against the interface ----------
  // Task.check(stimulus) -> { ok, problems: [text], combinations }. For every combination of option values (the
  // first 64) it makes images at the corners, the centre and a random point of the box and checks their size and
  // range, and that everything to be saved is plain data. Call it after the set's scripts and init() have run.
  function check(stimulus) {
    const problems = [], plain = (v, what) => {
      try { if (v !== undefined) JSON.parse(JSON.stringify(v)); } catch (e) { problems.push(`${what} is not plain data (${e.message})`); }
    };
    try { setup(stimulus); } catch (e) { return { ok: false, problems: [String(e.message || e)], combinations: 0 }; }
    if (typeof stimulus.name !== "string" || typeof stimulus.version !== "string") problems.push("name and version must be strings");
    if (!Number.isInteger(stimulus.size) || stimulus.size < 1) problems.push("size must be a positive whole number");
    let combos = [{}];
    for (const o of stimulus.options || []) {
      if (!o.id || !Array.isArray(o.choices) || !o.choices.length) { problems.push(`option "${o.id}" needs an id and choices`); continue; }
      combos = combos.flatMap(cb => o.choices.map(ch => Object.assign({}, cb, { [o.id]: ch[0] })));
    }
    combos = combos.slice(0, 64);
    const seen = new Map(), points = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0], [2 * rand() - 1, 2 * rand() - 1]];
    const fingerprints = {};
    for (const cb of combos) {
      const tag = Object.keys(cb).length ? ` (options ${JSON.stringify(cb)})` : "";
      try {
        setup(stimulus, { options: cb });
        const cond = condition();
        if (typeof cond !== "string") problems.push(`condition()${tag} must return a string`);
        else if (seen.has(cond)) problems.push(`options ${JSON.stringify(cb)} and ${seen.get(cond)} give the same condition "${cond}"`);
        else seen.set(cond, JSON.stringify(cb));
        const ax = axes(), bg = background();
        if (!Array.isArray(ax) || ax.length !== 2) problems.push(`axes${tag} must be two names`);
        if (bg.length !== 3 || bg.some(v => !(v >= 0 && v <= 1))) problems.push(`background${tag} must be within 0 ... 1`);
        if (S.info) plain(S.info(OPT), `info()${tag}`);
        const fp = fingerprint(), expected = (S.fingerprints || {})[cond];
        fingerprints[cond] = fp.fingerprint;
        if (expected && expected !== fp.fingerprint) problems.push(`fingerprint${tag} is ${fp.fingerprint}, but the set gives ${expected}`);
        if (3 * fp.image_ms > C.blank_ms) problems.push(`a trial's images take about ${Math.round(3 * fp.image_ms)} ms to make${tag}, `
          + `longer than the ${C.blank_ms} ms gap between trials`);
        if (S.instructions && typeof S.instructions(OPT) !== "string") problems.push(`instructions()${tag} must return a string`);
        for (const xy of points) {
          const at = ` at (${xy.map(v => v.toFixed(2)).join(", ")})${tag}`;
          const context = S.trial ? S.trial(OPT, RNG) : null;
          plain(context, `trial()${tag}`);
          for (const k of [0, 1, 2]) {
            const im = S.image(xy, k, context, OPT);
            const fr = framesOf(im).map(f => { pixels(f); return values(f); });   // throws on a wrong kind or size
            if (!same(fr, framesOf(S.image(xy, k, context, OPT)).map(values)))
              problems.push(`image()${tag} gives a different image when called twice with the same arguments: `
                          + "randomness must come from trial(), so that trials can be reproduced");
            let lo = Infinity, hi = -Infinity, bad = false;
            for (const v of fr) for (let i = 0; i < v.length; i++) { const x = v[i]; if (!(x === x)) bad = true; if (x < lo) lo = x; if (x > hi) hi = x; }
            if (bad) problems.push(`image${at} contains NaN`);
            else if (lo < -1e-9 || hi > 1 + 1e-9) problems.push(`image${at} is outside 0 ... 1 (${lo.toPrecision(3)} ... ${hi.toPrecision(3)})`);
            plain(im.log, `image().log${at}`);
          }
          if (S.describe) plain(S.describe(xy, OPT), `describe()${at}`);
        }
      } catch (e) { problems.push(`${String(e.message || e)}${tag}`); }
    }
    const unique = [...new Set(problems)];
    return { ok: unique.length === 0, problems: unique, combinations: combos.length, fingerprints };
  }

  return {
    VERSION, start, check, setup, condition, axes, startPlacement, planTrial, easyTrial, pixels, framesOf, encode, encodeExact, decode, aperture, keyPosition,
    toCSV, trialRecord, records, hasDOM, fingerprint, startChecks, measureFrames, gammaSummary, gammaLines, cardSummary,
    get current() { return current; }, get config() { return C; }, get options() { return OPT; },
    get placement() { return IL; },
  };
})();
if (typeof module !== "undefined") module.exports = Task;
