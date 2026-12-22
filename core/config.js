// Core settings: the defaults for every stimulus set. A stimulus set overrides any of them in its `config`
// (in its stimulus.js), and the settings actually used are saved in each session's header record.
// Change settings only between experiments: data collected with different settings should not be pooled.
window.CORE_CONFIG = {
  // ---- layout ----
  display_scale: 2,         // integer upsampling: 1 image pixel = display_scale *device* pixels (no smoothing)
  gap_px: 48,               // minimum clear gap between neighbouring images, in device pixels
  // "triangle": images at the corners of an equilateral triangle (1 = top, 2 = bottom left, 3 = bottom right),
  // fixation at the centroid. "row": left to right.
  layout: "triangle",
  // "circle": a disc (diameter = image size) fading into the background over aperture_edge_px image pixels.
  // "square": the full image.
  aperture: "circle",
  aperture_edge_px: 4,

  // ---- light ----
  // Stimulus sets give images in linear light, 0 ... 1 (fraction of display white, per channel).
  // gamma: 2.2 -> pixel = round(255 * L^(1/2.2)); "srgb" -> the sRGB transfer curve; 1 -> a display that is
  // linearized by a calibration table.
  gamma: 2.2,
  background: 0.2,          // linear light of the background: a number (grey) or [r, g, b]
  // dither: true -> every image pixel is set to one of the two 8-bit values next to its exact value, in a fixed
  // fine noise pattern whose local average is the exact linear light. Needed when thresholds are only a few
  // 8-bit steps wide (colour discrimination); it adds pixel noise of one 8-bit step. The page background, which
  // is a single colour, is still rounded to the nearest 8-bit value.
  dither: false,

  // ---- display check: the display's gamma, measured by brightness matching ----
  // Before the session the observer makes a plain square as bright as its surround of fine light and dark
  // lines, which fills the window and whose physical average is known. false: no check. "log": the settings and the fitted gamma are saved in
  // the session header and the images are unchanged. "apply": the images are also encoded with the fitted
  // gamma instead of `gamma` above, if the settings were consistent (otherwise `gamma` is kept, with a warning).
  gamma_match: false,
  // One setting per entry: the share of the way from black to white that the lines average to. 0.5 uses black
  // and white lines; 0.25 and 0.75 use the median 0.5 setting as one of the two line values, so 0.5 comes first.
  gamma_match_levels: [0.5, 0.5, 0.5, 0.25, 0.75],
  gamma_match_reuse_hours: 12,   // a check made in this browser on this screen within this time is reused; 0: never

  // ---- display check: the screen's size, measured with a bank card ----
  // Before the session the observer holds a credit, bank or ID card (85.60 x 53.98 mm) against the screen and
  // makes a rectangle the same size, twice. false: no check. "log": pixels per millimetre, and the size of an
  // image in millimetres, are saved in the session header; nothing on the screen changes.
  card_match: false,
  card_match_settings: 2,
  card_match_reuse_days: 30,     // a check made in this browser on this screen within this time is reused; 0: never

  // ---- session ----
  n_trials: 400,
  break_every: 100,
  n_practice: 10,           // easy practice trials with feedback, logged with practice: true
  practice_distance: 1.2,   // reference-probe distance of practice trials (box units; the box is [-1, 1]^2)
  catch_rate: 0.05,         // share of main trials that are very easy, to check attention; not used by placement
  catch_distance: 1.2,
  // Debug mode (or ?debug=1 in the address): the images stay up until the answer (view_ms is ignored), there is
  // no blank between trials (blank_ms is ignored), and the
  // C key or the Capture button saves a PNG of what the three canvases hold, and reports
  // whether the canvases hold the pixel values that were computed. For finding display problems, not for data.
  debug: false,

  // ---- safeguards ----
  // A stimulus set may list the fingerprint its images should have in each condition (see the README). If the
  // images made in this browser differ: "block" (the session cannot start) or "warn".
  fingerprint_mismatch: "block",
  confirm_close: true,      // ask before the tab is closed during a session or before the data are downloaded

  // ---- timing (ms) ----
  fixation_ms: 500,
  // The images are shown for view_ms, then the stimuli go blank (fixation stays) and the answer can still be
  // given. null = the images stay until the response. Each trial logs the measured display time (shown_ms).
  view_ms: 1000,
  blank_ms: 500,
  feedback: true,
  feedback_ms: 400,

  // ---- trial placement (core/placement.js): interleaved per-reference staircases ----
  // K references are active at once and shown in turn, each with its own direction and its own weighted up/down
  // staircase on the reference-probe distance (target 85% correct). A reference retires after >= min_correct
  // correct and >= min_wrong wrong answers (or max_trials) and the next point of a scrambled Sobol sequence over
  // (x, y, direction) replaces it. New references start at the median final distance of their nearest retired
  // neighbours (alpha until enough have retired). A subject's sequence position and retired references are kept
  // in the browser per stimulus set and condition, so later sessions continue where the last one stopped.
  interleaved: {
    K: 50,
    alpha: 0.3,             // starting distance until 10 references have retired: tune per stimulus set
    // 85% correct is about where one trial says most about the threshold in a three-alternative task with a few
    // percent of lapses; it is above the threshold itself (2/3 correct), which the model fit estimates.
    target_p: 0.85,
    down: 0.9,              // distance x 0.9 after a correct answer, x 0.9^-(0.85/0.15) = 1.82 after an error
    down_first: 0.7,        // larger steps until the reference's first error
    min_correct: 2, min_wrong: 2,
    max_trials: 16,         // a reference that has not retired by then is dropped ("capped")
    neighbours: 5,
  },
};
