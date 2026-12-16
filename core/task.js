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
"use strict";

const Task = (() => {
  const VERSION = "0.1.0";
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
    C.interleaved = Object.assign({}, ...layers.map(l => l.interleaved || {}));
    OPT = {};
    for (const o of S.options || []) {
      const v = over.options && o.id in over.options ? over.options[o.id] : o.value;
      if (!o.choices.some(c => String(c[0]) === String(v))) throw new Error(`option "${o.id}" has no choice "${v}"`);
      OPT[o.id] = o.choices.find(c => String(c[0]) === String(v))[0];
    }
    N = S.size;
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
    return {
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
  function encode(L) {
    L = Math.min(Math.max(L, 0), 1);
    if (C.gamma === "srgb") return Math.round(255 * (L <= 0.0031308 ? 12.92 * L : 1.055 * L ** (1 / 2.4) - 0.055));
    return Math.round(255 * L ** (1 / C.gamma));
  }
  function background() {
    const b = S.background ? S.background(OPT) : C.background;
    return Array.isArray(b) ? b : [b, b, b];
  }
  // The RGBA bytes of an image { lum | rgb | uniform }, faded into the background (in linear light) by the aperture.
  function pixels(im) {
    const out = new Uint8ClampedArray(4 * N * N), bg = background();
    const kinds = ["lum", "rgb", "uniform"].filter(k => im[k] != null);
    if (kinds.length !== 1) throw new Error("an image needs exactly one of lum, rgb or uniform");
    const want = { lum: N * N, rgb: 3 * N * N, uniform: 3 }[kinds[0]];
    if (im[kinds[0]].length !== want) throw new Error(`image.${kinds[0]} has ${im[kinds[0]].length} values, not ${want}`);
    for (let i = 0; i < N * N; i++) {
      const w = AP ? AP[i] : 1;
      for (let c = 0; c < 3; c++) {
        const L = im.lum ? im.lum[i] : im.rgb ? im.rgb[3 * i + c] : im.uniform[c];
        out[4 * i + c] = encode(bg[c] + w * (L - bg[c]));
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
  function makeCanvases() {
    const stim = $("stim"), arena = $("arena"), lay = layout(), side = N * C.display_scale;
    arena.style.width = `${lay.w}px`; arena.style.height = `${lay.up + lay.down}px`;
    arena.style.left = `calc(50% - ${lay.w / 2}px)`; arena.style.top = `calc(50% - ${lay.up}px)`;
    stim.innerHTML = "";
    return lay.centres.map(([cx, cy], k) => {
      const cv = document.createElement("canvas");
      cv.width = side; cv.height = side;
      cv.style.width = cv.style.height = `${lay.a}px`;
      cv.style.left = `${lay.w / 2 + cx - lay.a / 2}px`; cv.style.top = `${lay.up + cy - lay.a / 2}px`;
      // Clip the canvas to the disc: the corners of its square would otherwise cover the edge of a neighbouring
      // disc (and take clicks meant for the background).
      if (AP) cv.style.borderRadius = "50%";
      cv.dataset.position = String(k + 1);
      stim.appendChild(cv);
      return cv;
    });
  }
  let scratch = null;
  function draw(cv, im) {
    if (!scratch) { scratch = document.createElement("canvas"); scratch.width = scratch.height = N; }
    const sctx = scratch.getContext("2d"), id = sctx.createImageData(N, N);
    id.data.set(pixels(im));
    sctx.putImageData(id, 0, 0);
    const ctx = cv.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(scratch, 0, 0, cv.width, cv.height);
  }

  // ---------- data ----------
  const records = [];
  let storageKey = null;
  function save() {
    try { localStorage.setItem(storageKey, records.map(r => JSON.stringify(r)).join("\n")); } catch (e) { /* storage unavailable */ }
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
  function base() { const h = records[0]; return `${S.name}_${h.subject}_s${h.session}`; }
  function downloadJSONL() { download(`${base()}.jsonl`, records.map(r => JSON.stringify(r)).join("\n") + "\n", "application/x-ndjson"); }
  function downloadCSV() { download(`${base()}.csv`, toCSV(records.filter(r => r.type === "trial")), "text/csv"); }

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
  function trialRecord(tr, t, subject, session, answer, ilAfter) {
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
      synth_ms: tr.synth_ms,
    };
  }
  function headerRecord(subject, session) {
    return {
      type: "session", subject, session, started: new Date().toISOString(), core_version: VERSION,
      stimulus: { name: S.name, version: S.version, axes: axes(), size: N, info: S.info ? S.info(OPT) : null },
      options: OPT, condition: condition(), config: C, background: background(),
      user_agent: navigator.userAgent, device_pixel_ratio: window.devicePixelRatio || 1,
      screen: [screen.width, screen.height], window: [window.innerWidth, window.innerHeight],
    };
  }

  // ---------- main loop ----------
  async function run(subject, session) {
    storageKey = `oddity:${S.name}:${subject}:${session}:${Date.now()}`;
    records.length = 0;
    records.push(headerRecord(subject, session));
    records[0].placement = startPlacement(subject);
    save();
    const canvases = makeCanvases(), bg = background().map(encode);
    document.body.style.background = `rgb(${bg.join(",")})`;
    const nPrac = C.n_practice || 0, nTot = nPrac + C.n_trials;
    let next = planTrial(nPrac > 0);
    for (let i = 1; i <= nTot; i++) {
      const tr = next, t = tr.practice ? i : i - nPrac;
      current = tr;
      if (i === nPrac + 1 && nPrac > 0) await pause("Practice done", "The main experiment starts now. Many trials will be hard: just give your best guess.", true);
      show("trial"); $("stim").style.visibility = "hidden"; $("stim").style.opacity = "1";
      $("progress").textContent = tr.practice ? `practice ${t} / ${nPrac}` : `${t} / ${C.n_trials}`;
      tr.images.forEach((im, k) => draw(canvases[k], im));
      await sleep(C.fixation_ms);
      $("stim").style.visibility = "visible";
      const onset = await nextFrame();              // the frame on which the images appear
      // Limited viewing (view_ms): hide the images on the first frame at least view_ms after onset (to within half
      // a frame), using opacity so that the blank stimuli can still be clicked. The answer can come later.
      let offset = null, responded = false;
      if (C.view_ms != null) {
        const tick = time => {
          if (responded) return;
          if (time - onset >= C.view_ms - 8) { $("stim").style.opacity = "0"; offset = time; }
          else onFrame(tick);
        };
        onFrame(tick);
      }
      const answer = await waitResponse(canvases, onset);
      responded = true;
      answer.shown_ms = offset != null ? offset - onset : null;   // null: answered while the images were visible
      const correct = answer.response === tr.odd;
      const ilAfter = tr.il ? IL.update(tr.il.id, correct, tr.il) : null;
      if (tr.il) try {
        localStorage.setItem(stateKey(subject), JSON.stringify({ next_index: IL.nextIndex, retired: IL.retired }));
      } catch (e) { /* no storage */ }
      records.push(trialRecord(tr, t, subject, session, answer, ilAfter));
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
        await pause("Break", `${t} of ${C.n_trials} trials done. Rest, then continue.`, true);
    }
    current = null;
    records.push(Object.assign({ type: "placement_summary" }, IL.summary())); save();
    await pause("Done", "Thank you! Please download the data.", false);
  }

  // ---------- start screen ----------
  function refreshStart() {
    $("title").textContent = S.title || S.name;
    const what = S.instructions ? S.instructions(OPT)
      : "On each trial you will see three images. Two of them are the same and one is different.";
    $("task-text").textContent = what;
    $("keys").textContent = C.layout === "row" ? "the left, up or right arrow key (left, middle, right image)"
                                               : "the up, left or right arrow key (top, bottom left, bottom right image)";
    let meta = `${S.name} (${S.version}) · condition: ${condition()} · ${C.n_trials} trials · ${N}px images × `
             + `${C.display_scale} device px · view ${C.view_ms} ms · gamma ${C.gamma} · core ${VERSION}`;
    const lay = layout();
    if (lay.w > window.innerWidth || 2 * Math.max(lay.up, lay.down) > window.innerHeight)
      meta += ` · WARNING: the stimuli need ${Math.round(lay.w)}×${Math.round(2 * Math.max(lay.up, lay.down))} px but the `
            + `window is ${window.innerWidth}×${window.innerHeight}; go full screen or reduce display_scale.`;
    $("meta").textContent = meta;
  }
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
    refreshStart();
    $("go").disabled = false; $("go").textContent = "Start";
    $("go").onclick = () => {
      const subject = $("subject").value.trim(), session = $("session").value.trim();
      if (!subject) { $("subject").focus(); return; }
      run(subject, session);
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
  .screen { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; flex-direction: column; }
  .screen.on { display: flex; }
  .panel { max-width: 620px; padding: 24px 28px; background: rgba(255,255,255,0.85); border-radius: 8px; }
  .panel label { display: block; margin: 10px 0 4px; }
  .panel input { font: inherit; padding: 4px 6px; width: 240px; }
  .panel select { font: inherit; padding: 3px 4px; }
  button { font: inherit; padding: 6px 14px; margin: 12px 8px 0 0; cursor: pointer; }
  #arena { position: absolute; }
  #stim { position: absolute; inset: 0; }
  #stim canvas { position: absolute; display: block; image-rendering: pixelated; cursor: pointer; }
  #fix { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); font: 32px monospace; line-height: 1;
         color: #111; user-select: none; pointer-events: none; z-index: 1; }
  #progress { position: absolute; bottom: 8px; right: 12px; font-size: 12px; opacity: 0.5; }
  .small { font-size: 13px; opacity: 0.75; }
  #meta { white-space: pre-wrap; }`;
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
    <button id="go" disabled>Loading…</button>
    <p class="small" id="meta"></p>
  </div></div>
  <div id="trial" class="screen"><div id="arena"><div id="stim"></div></div><div id="fix">+</div></div>
  <div id="pause" class="screen"><div class="panel">
    <h3 style="margin-top:0" id="pause-title">Break</h3>
    <p id="pause-text"></p>
    <button id="resume">Continue</button>
    <button class="dl-jsonl">Download JSONL</button>
    <button class="dl-csv">Download CSV</button>
  </div></div>
  <div id="progress"></div>`;
  function mount() {
    if ($("start")) return;
    const style = document.createElement("style"); style.textContent = CSS; document.head.appendChild(style);
    document.body.insertAdjacentHTML("beforeend", HTML);
  }

  // Task.start(stimulus[, { config, options }]): build the screens, load the set's files and show the start screen.
  // The page address can preset things: ?<option id>=<value>&trials=N&subject=...&session=...&lock=1&check=1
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
      const report = params.get("check") ? check(stimulus) : null;       // ?check=1: test the set first
      setup(stimulus, { options, config });
      if (!document.title) document.title = S.title || S.name;
      buildStart(params);
      if (report) $("meta").textContent += `\n\nInterface check (${report.combinations} option combinations): `
        + (report.ok ? "passed." : `${report.problems.length} problem(s):\n- ${report.problems.join("\n- ")}`);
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
        if (S.instructions && typeof S.instructions(OPT) !== "string") problems.push(`instructions()${tag} must return a string`);
        for (const xy of points) {
          const at = ` at (${xy.map(v => v.toFixed(2)).join(", ")})${tag}`;
          const context = S.trial ? S.trial(OPT, RNG) : null;
          plain(context, `trial()${tag}`);
          for (const k of [0, 1, 2]) {
            const im = S.image(xy, k, context, OPT);
            pixels(im);                                      // throws on a wrong kind or size
            const v = im.lum || im.rgb || im.uniform;
            let lo = Infinity, hi = -Infinity, bad = false;
            for (let i = 0; i < v.length; i++) { const x = v[i]; if (!(x === x)) bad = true; if (x < lo) lo = x; if (x > hi) hi = x; }
            if (bad) problems.push(`image${at} contains NaN`);
            else if (lo < -1e-9 || hi > 1 + 1e-9) problems.push(`image${at} is outside 0 ... 1 (${lo.toPrecision(3)} ... ${hi.toPrecision(3)})`);
            plain(im.log, `image().log${at}`);
          }
          if (S.describe) plain(S.describe(xy, OPT), `describe()${at}`);
        }
      } catch (e) { problems.push(`${String(e.message || e)}${tag}`); }
    }
    const unique = [...new Set(problems)];
    return { ok: unique.length === 0, problems: unique, combinations: combos.length };
  }

  return {
    VERSION, start, check, setup, condition, axes, startPlacement, planTrial, easyTrial, pixels, encode, aperture, keyPosition,
    toCSV, trialRecord, records, hasDOM,
    get current() { return current; }, get config() { return C; }, get options() { return OPT; },
    get placement() { return IL; },
  };
})();
if (typeof module !== "undefined") module.exports = Task;
