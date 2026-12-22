# oddity

The core of a browser task for measuring discrimination thresholds across a two-dimensional stimulus space. On
each trial three images are shown, two of the same point of the space (the reference) and one of a nearby point
(the probe), and the observer picks the odd one out.

This repository contains no experiment. It does the trial loop and timing, the screens and layout, responses,
adaptive trial placement and the data files. An **experiment** lives in its own repository and consists of a
**stimulus set**, one file that turns a point (x, y) into an image, and a short page that loads this core at a
fixed version.

## Making an experiment

In a new repository, create two files. `index.html`:

```html
<!doctype html>
<meta charset="utf-8">
<title>My experiment</title>
<script src="https://cdn.jsdelivr.net/gh/ahwillia/oddity@v0.6.3/core/config.js"></script>
<script src="https://cdn.jsdelivr.net/gh/ahwillia/oddity@v0.6.3/core/placement.js"></script>
<script src="https://cdn.jsdelivr.net/gh/ahwillia/oddity@v0.6.3/core/task.js"></script>
<script src="stimulus.js"></script>
<script>Task.start(window.STIMULUS);</script>
```

and `stimulus.js`, which defines `window.STIMULUS`. Copy [`example/stimulus.js`](example/stimulus.js) (uniform
colour discs in a plane of CIELAB, about 40 lines; an example, **not** a calibrated colour experiment).

Open `index.html` in Chrome: no server or installation is needed, only an internet connection to fetch the core.
Hosting the repository with GitHub Pages gives a link to send to observers.

`@v0.6.3` pins the core: the experiment keeps running the same code until you change that number, and every data
file records the core version it was collected with. To work without a connection, download the three files and
load them from your own folder instead.

## The stimulus set

The stimulus space is always the box [-1, 1]², and the set decides what the two coordinates mean.

| field | required | what |
|---|---|---|
| `name`, `version` | yes | data are pooled only within one name, version and condition; **change `version` whenever the images change** |
| `size` | yes | image side in image pixels |
| `image(xy, k, context, opt)` | yes | the image of point `xy` for position `k` (0, 1, 2), in **linear light, 0 … 1**. Return `{ lum }` (size² luminances), `{ rgb }` (3·size² values) or `{ uniform: [r, g, b] }`, plus an optional `log` saved with the trial |
| `title`, `axes` | | start-screen title; names of x and y (may be a function of `opt`) |
| `options` | | start-screen menus, `[{ id, label, choices: [[value, text], …], value }]`. The chosen values are passed to every function as `opt` |
| `condition(opt)` | | names the condition (default: the option values) |
| `instructions(opt)` | | the first sentences on the start screen |
| `trial(opt, rng)` | | whatever the three images of one trial share, e.g. a random seed or which surface; passed to `image` as `context` and saved with the trial |
| `describe(xy, opt)` | | physical parameters of a point, saved for the reference and the probe |
| `background(opt)` | | linear light of the background, if it depends on the options |
| `config` | | overrides of [`core/config.js`](core/config.js) (timing, layout, gamma, placement settings) |
| `scripts`, `init()` | | further files to load first (e.g. image data), then a function to call once |
| `info(opt)` | | anything to save in the session header |
| `fingerprints` | | `{ condition: fingerprint }`: what the images should be in each condition (see [Checks](#checks)) |

The core applies the circular aperture, blends into the background, and converts linear light to pixel values
(`gamma: 2.2`, `"srgb"`, or `1` for a linearized display). A set that needs a calibrated display should do its
own conversion to linear display RGB in `image`.

**Movies.** `image` may return a movie instead of a still image: `{ frames: [image, image, …], frame_ms }`,
where each frame is an image as above and `frame_ms` is how long each is shown (default 1000/60). The movie
starts with the trial's images, restarts from its first frame after its last, and stops when the images are
hidden (`view_ms`) or the answer is given. On each display frame the core shows the movie frame that is due, so
a movie plays at its own speed on any display, but it is only smooth when `frame_ms` is a whole number of
display frames. Every frame's pixel values are worked out before the trial starts, so a movie costs memory
(4·size² bytes per frame per image) and time between trials.

`image()` must be repeatable: called twice with the same arguments it must give the same image. Any randomness
belongs in `trial()`, whose result is saved, so that every trial can be reproduced from the data file.

## Presetting a session in the address

```
index.html?lightness=60&trials=200&subject=ab&session=2&lock=1
```

Any of the set's option ids (here `lightness`) presets that menu; `trials`, `subject` and `session` fill those
fields; `lock=1` hides the condition menus, for links sent to observers. `gamma_match=log`, `apply` or `off`
and `card_match=log` or `off` set the display checks described below. `debug=1` starts debug mode.

### Debug mode

`index.html?debug=1` is for tracking down an image that looked wrong. It is not for collecting data: the files are
named `..._debug` and the header records `debug: true`.

- The images stay on the screen until the answer, and the blank between trials is skipped.
- Before answering, press **C** (or the Capture button at the bottom left). This saves a PNG of the three
  canvases as laid out, device pixel for device pixel. The line at the bottom names the file and flashes, and
  has a link to the image in case the browser did not save it.
- The line at the bottom then says whether the canvases hold exactly the pixel values that were computed.
  If they do and an image still looks wrong, the cause lies after the canvas (the browser's compositing, the
  display, or the eye): take a screenshot and a photo of the screen as well, and compare them with the PNG.
- The data file gets a `capture` event with the trial's points, the images' logged values and the share of
  mismatching pixels per canvas, and the trial is flagged `captured`.

## Running a session

Enter a subject ID, choose the condition, and press Start. Answer with the arrow keys (↑ top, ← bottom left,
→ bottom right) or by clicking. The images are shown for 1 second. At the end, download the JSONL file: nothing
is uploaded anywhere.

## Checks

The core checks the stimuli, the display and the data as it goes. Nothing pops up during trials. Problems are
listed on the start screen, where they can still be fixed, written to the data file, and mentioned on the break
and end screens.

**The stimulus fingerprint.** At startup the core makes the images of six fixed points of the box and hashes
them (in linear light, so display settings don't matter). The fingerprint is shown on the start screen and
saved in every session header. If the set lists the fingerprint it expects for a condition in `fingerprints`,
and this browser makes different images, **the session cannot start**: a stimulus file is damaged or out of
date, or the stimuli were changed without updating the fingerprint. (`fingerprint_mismatch: "warn"` in the
config only warns.) Pool sessions only if their fingerprints agree.

**On the start screen** (warnings; they don't block):

| code | meaning |
|---|---|
| `not_repeatable` | `image()` gave two different images for the same arguments |
| `slow_images` | making a trial's three images takes longer than the gap between trials |
| `does_not_fit` | the window is too small for the three images |
| `zoomed` | the page is pinch-zoomed |
| `no_storage` | the browser will not keep a backup copy of the session |

**Once per session**, saved in the header as `display`:

- `pixel_exact`: every image sits on whole device pixels at its true size. Positions are rounded to device
  pixels, so this should hold at any window size, zoom or display scaling.
- `canvas_mismatch` (a trial flag and a warning): every trial, the three canvases are read back and compared with
  the images that were drawn; a canvas that is still wrong after a second attempt flags the trial.
- `readback`: the canvas holds exactly the pixel values that were computed. It fails if a privacy setting or an
  extension alters canvas data.
- `frame_ms`: the time between display frames (16.7 ms at 60 Hz), or null if the browser doesn't report frames.

**On every trial**, saved in the trial's `flags` (an empty list for a clean trial):

| flag | meaning |
|---|---|
| `blur`, `hidden` | the window lost focus, or the tab was hidden, during the trial |
| `resized`, `does_not_fit` | the window was resized, or is too small for the images |
| `long_display` | the images stayed up more than 1.5 frames longer than `view_ms` |
| `slow_images` | this trial's images took longer to make than the gap between trials |
| `skipped_frames` | movies only: at least one movie frame was never shown (the display was late or slower than the movie) |

For movies, a `frame_rate_mismatch` warning is saved once if the movie's `frame_ms` is not a whole number of
display frames.

Window events are also saved as `event` lines, and other problems (for example the backup failing part-way) as
`warning` lines. The last line of the file, `session_end`, counts the flagged trials and lists the warnings.

**Not losing data.** The session is copied to the browser's storage after every trial, and the file records
whether that worked (`storage_ok`). Closing the tab during a session, or before the data are downloaded, asks
for confirmation.

**Dithering.** With `dither: true` in the set's `config`, each image pixel takes one of the two 8-bit values next
to its exact value, in a fixed fine noise pattern whose local average is the exact linear light. Use it when
thresholds are only a few 8-bit steps wide, as in colour discrimination. It adds pixel noise of one 8-bit step,
and equal images stay equal pixel for pixel. The page background is a single colour and is still rounded.

**Measuring the display's gamma.** With `gamma_match: "log"` in the set's `config` (or `?gamma_match=log` in
the address), a session starts with a short display check. The window fills with fine light and dark lines,
each one row of device pixels, which on most screens blend into an even grey. The observer makes a plain square
as bright as that surround. The lines' physical average is known whatever the display's gamma, so the pixel value chosen gives one
point of the display's transfer curve: level = (value / 255)^gamma.

- **Settings:** five by default (`gamma_match_levels`): three at half-way between black and white, then one
  each at a quarter and three quarters, which use the half-way match as one of the two line values.
- **Result:** saved in the header as `gamma_match`: every setting (line values, starting value, chosen value,
  time), the fitted `gamma`, `gamma_by_level`, the `spread` between settings, whether the patch was drawn on
  whole device pixels (`pixel_exact`), and `valid` (a gamma between 1.2 and 3.2, spread at most 0.25, no setting
  at the end of the slider).
- **`"log"` or `"apply"`:** `"log"` only records the result. `"apply"` also encodes the session's images with the
  fitted gamma in place of the set's nominal `gamma`, if the result is valid; `nominal_gamma` and `applied` say
  what happened. An invalid result adds a `gamma_match_inconsistent` warning and leaves the images as they were.
- **Reuse:** a check made in the same browser on the same screen within `gamma_match_reuse_hours` (12) is
  reused, marked `reused: true`; the start screen says so and has a button to repeat it.

The check measures the whole path from pixel value to light as the stimuli use it, but only for grey, only at
three levels, and only as well as the observer can match. It does not measure the display's maximum luminance,
its colours or the room's lighting.

**Measuring the screen's size.** With `card_match: "log"` in the set's `config` (or `?card_match=log` in the
address), a session starts with a screen size check, before the gamma check if both are on. The observer holds a
credit, bank or ID card (85.60 × 53.98 mm) against the screen and makes a rectangle the same size, twice.

- **Result:** saved in the header as `card_match`: each setting, `css_px_per_mm`, `device_px_per_mm`, how far
  apart the settings were (`spread_percent`), the screen's size in millimetres (`screen_mm`), the width of one
  image in millimetres (`image_mm`), and `valid` (settings within 3% of each other, and 2 to 10 CSS pixels per
  millimetre).
- **Reuse:** a check made in the same browser on the same screen within `card_match_reuse_days` (30) is reused,
  carried over in device pixels so that a change of browser zoom does not matter. The start screen has a button
  to repeat it.
- **Nothing on the screen changes:** the images are still drawn at a whole number of device pixels per image
  pixel. The check only records how large that is.

The check gives sizes on the screen. Visual angle also needs the viewing distance, which is not measured.

**Checking a new stimulus set.** Add `?check=1` to the page address. For every combination of options the core
makes images at the corners and centre of the box and reports wrong sizes, values outside 0 … 1, images that
aren't repeatable, slow images, and anything to be saved that isn't plain data. It also lists the fingerprints,
ready to paste into the set. `Task.check(STIMULUS)` returns the same report to a script.

## Trial placement

[`core/placement.js`](core/placement.js), the same for every experiment. 50 reference points are active at once
and shown in turn. Each has its own direction and its own staircase on the reference–probe distance, aiming at
85% correct, where a trial says most about the threshold (the threshold itself is the 2/3 point). A reference retires after at least 2 correct and 2 wrong answers, and the next point of a scrambled
Sobol sequence over (x, y, direction) replaces it. New references start at the distance where their nearest
retired neighbours ended. The browser remembers each subject's position in the sequence per stimulus set and
condition, so later sessions continue where the last one stopped. The first 10 trials are easy practice trials,
and 5% of the rest are easy catch trials.

The starting distance `interleaved.alpha` depends on the stimuli: set it in the set's `config` from pilot data.

## Data

One JSONL file per session: a header line, one line per trial, any `event` and `warning` lines, a placement
summary and a `session_end` line.

- **Header (`type: "session"`):** subject, session, `stimulus` (name, version, axes, size, info), `options`,
  `condition`, the full `config`, the background, the core version, the placement seed and start, `checks`
  (the fingerprint and the start-screen warnings), `display`, `gamma_match` and `card_match` (if those checks are on), and
  browser and screen details.
- **Trial (`type: "trial"`):** `ref_xy`, `probe_xy`, `odd_position`, `response`, `correct`, `rt_ms` (from image
  onset), `shown_ms`, `response_input`, `practice`, `is_catch`, `placement`, `distance`, `truncated`, the
  reference's placement history (`ref_id`, `ref_trial`, `ref_start`, `ref_status_after`), `flags`, and the
  set's own records: `stimulus_ref`, `stimulus_probe`, `context` and `images`. Movie trials also have `movie`: each image's `n_frames` and `frame_ms`, and
  `frames_shown` and `frames_skipped` (changes of frame on the screen, and movie frames never shown).

For a model fit, the inputs are `ref_xy`, `probe_xy` and `correct` of the non-practice trials of one condition.
Pool sessions only when the header's stimulus name, version, `condition` and fingerprint all agree. Analysis and model
fitting are not part of this repository.

## Developing the core

```
pip install -r requirements.txt
python -m pytest tests
```

- `test_task.py`, `test_placement.py`: the core, run in V8 from Python.
- `test_example.py`: `Task.check`, and the example set.
- `test_browser.py`: whole sessions in headless Chrome with a scripted observer, checking that the data file
  records what was shown and what was answered (skipped if Chrome isn't installed).
- `simulate.py`, `observers.py`: the placement run against a simulated observer. `python tests/simulate.py
  --trials 2000` prints where the trials land, which is useful when changing the placement settings.

To release a version, set `VERSION` in `core/task.js`, commit, and tag the commit `vX.Y.Z`. Experiments move to
it by changing the version in their three script links.

| path | what |
|---|---|
| `core/task.js` | the task: screens, trial loop, display, responses, data files, checks |
| `core/placement.js` | trial placement |
| `core/config.js` | default settings, with comments |
| `example/` | a complete miniature experiment: the page and a stimulus set to copy |
| `tests/` | the tests, and the placement simulator |
