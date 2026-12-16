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
<script src="https://cdn.jsdelivr.net/gh/ahwillia/oddity@v0.1.0/core/config.js"></script>
<script src="https://cdn.jsdelivr.net/gh/ahwillia/oddity@v0.1.0/core/placement.js"></script>
<script src="https://cdn.jsdelivr.net/gh/ahwillia/oddity@v0.1.0/core/task.js"></script>
<script src="stimulus.js"></script>
<script>Task.start(window.STIMULUS);</script>
```

and `stimulus.js`, which defines `window.STIMULUS`. Copy [`example/stimulus.js`](example/stimulus.js) (uniform
colour discs in a plane of CIELAB, about 40 lines; an example, **not** a calibrated colour experiment).

Open `index.html` in Chrome: no server or installation is needed, only an internet connection to fetch the core.
Hosting the repository with GitHub Pages gives a link to send to observers.

`@v0.1.0` pins the core: the experiment keeps running the same code until you change that number, and every data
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

The core applies the circular aperture, blends into the background, and converts linear light to pixel values
(`gamma: 2.2`, `"srgb"`, or `1` for a linearized display). A set that needs a calibrated display should do its
own conversion to linear display RGB in `image`.

**Checking a set.** Add `?check=1` to the page address: the start screen then reports whether the set meets the
interface, after making images at the corners and centre of the box for every combination of options (sizes,
values within 0 … 1, and that everything to be saved is plain data). `Task.check(STIMULUS)` returns the same
report to a script.

## Presetting a session in the address

```
index.html?lightness=60&trials=200&subject=ab&session=2&lock=1
```

Any of the set's option ids (here `lightness`) presets that menu; `trials`, `subject` and `session` fill those
fields; `lock=1` hides the condition menus, for links sent to observers.

## Running a session

Enter a subject ID, choose the condition, and press Start. Answer with the arrow keys (↑ top, ← bottom left,
→ bottom right) or by clicking. The images are shown for 1 second. At the end, download the JSONL file: nothing
is uploaded anywhere.

## Trial placement

[`core/placement.js`](core/placement.js), the same for every experiment. 50 reference points are active at once
and shown in turn. Each has its own direction and its own staircase on the reference–probe distance, aiming at
2/3 correct. A reference retires after at least 2 correct and 2 wrong answers, and the next point of a scrambled
Sobol sequence over (x, y, direction) replaces it. New references start at the distance where their nearest
retired neighbours ended. The browser remembers each subject's position in the sequence per stimulus set and
condition, so later sessions continue where the last one stopped. The first 10 trials are easy practice trials,
and 5% of the rest are easy catch trials.

The starting distance `interleaved.alpha` depends on the stimuli: set it in the set's `config` from pilot data.

## Data

One JSONL file per session: a header line, one line per trial, and a placement summary.

- **Header (`type: "session"`):** subject, session, `stimulus` (name, version, axes, size, info), `options`,
  `condition`, the full `config`, the background, the core version, the placement seed and start, and browser
  and screen details.
- **Trial (`type: "trial"`):** `ref_xy`, `probe_xy`, `odd_position`, `response`, `correct`, `rt_ms` (from image
  onset), `shown_ms`, `response_input`, `practice`, `is_catch`, `placement`, `distance`, `truncated`, the
  reference's placement history (`ref_id`, `ref_trial`, `ref_start`, `ref_status_after`), and the set's own
  records: `stimulus_ref`, `stimulus_probe`, `context` and `images`.

For a model fit, the inputs are `ref_xy`, `probe_xy` and `correct` of the non-practice trials of one condition.
Pool sessions only when the header's stimulus name, version and `condition` all agree. Analysis and model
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
| `core/task.js` | the task: screens, trial loop, display, responses, data files, `Task.check` |
| `core/placement.js` | trial placement |
| `core/config.js` | default settings, with comments |
| `example/` | a complete miniature experiment: the page and a stimulus set to copy |
| `tests/` | the tests, and the placement simulator |
