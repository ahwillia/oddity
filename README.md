# oddity

A browser task for measuring discrimination thresholds across a two-dimensional stimulus space, with the stimuli
kept separate from everything else. On each trial three images are shown, two of the same point of the space
(the reference) and one of a nearby point (the probe), and the observer picks the odd one out.

The **core** does the trial loop and timing, the layout, responses, adaptive trial placement and the data files.
A **stimulus set** is one folder with one file that turns a point (x, y) into an image. To run a new experiment
you add a stimulus set; you don't copy the task.

One example set is included, `color-patches`: uniform colour discs in a plane of CIELAB. It is about 40 lines,
meant to be copied, and is **not** a calibrated colour experiment.

## Running it

Open `index.html` in Chrome and choose a stimulus set. No server or installation is needed. Enter a subject ID,
choose the condition, and press Start. Answer with the arrow keys (↑ top, ← bottom left, → bottom right) or by
clicking. At the end, download the JSONL file.

The address selects the set and can preset everything else, which is how you send someone a link:

```
index.html?stimulus=color-patches&lightness=60&trials=200&subject=ab&session=2&lock=1
```

`stimulus` is the set's folder name; any of the set's option ids (here `lightness`) presets that menu;
`trials`, `subject` and `session` fill those fields; `lock=1` hides the condition menus.

## Adding a stimulus set

1. Make a folder `stimuli/<name>/` with a `stimulus.js` that defines `window.STIMULUS` (copy
   `stimuli/color-patches/stimulus.js`).
2. Add a line for it to `stimuli/index.js`.
3. Run `python -m pytest tests`: every listed set is checked against the interface automatically.

The stimulus space is always the box [-1, 1]², and the set decides what the two coordinates mean. The set
provides:

| field | required | what |
|---|---|---|
| `name`, `version` | yes | data are pooled only within one name, version and condition; **change `version` whenever the images change** |
| `size` | yes | image side in image pixels |
| `image(xy, k, context, opt)` | yes | the image of point `xy` for position `k` (0, 1, 2), in **linear light, 0 … 1**. Return `{ lum }` (size² luminances), `{ rgb }` (3·size² values) or `{ uniform: [r, g, b] }`, plus an optional `log` saved with the trial |
| `title`, `axes` | | start-screen title; names of x and y for plots (may be a function of `opt`) |
| `options` | | start-screen menus, `[{ id, label, choices: [[value, text], …], value }]`. The chosen values are passed to every function as `opt` |
| `condition(opt)` | | names the condition (default: the option values) |
| `instructions(opt)` | | the first sentences on the start screen |
| `trial(opt, rng)` | | whatever the three images of one trial share, e.g. a random seed or which surface; passed to `image` as `context` and saved with the trial |
| `describe(xy, opt)` | | physical parameters of a point, saved for the reference and the probe |
| `background(opt)` | | linear light of the background, if it depends on the options |
| `config` | | overrides of `core/config.js` (timing, layout, gamma, placement settings) |
| `scripts`, `init()` | | further files of the folder to load first (e.g. image data), then a function to call once |
| `info(opt)` | | anything to save in the session header |

The core applies the circular aperture, blends into the background, and converts linear light to pixel values
(`gamma: 2.2`, `"srgb"`, or `1` for a linearized display). A set that needs a calibrated display should do its
own conversion to linear display RGB in `image`.

A set with a heavy pipeline behind it (rendering, texture synthesis) should keep that pipeline in its own
repository and copy only its output into the set's folder: data files listed in `scripts`, and a short
`stimulus.js` that connects them to the task.

## Trial placement

`core/placement.js`, the same for every set. 50 reference points are active at once and shown in turn. Each has
its own direction and its own staircase on the reference–probe distance, aiming at 2/3 correct. A reference
retires after at least 2 correct and 2 wrong answers, and the next point of a scrambled Sobol sequence over
(x, y, direction) replaces it. New references start at the distance where their nearest retired neighbours ended.
The browser remembers each subject's position in the sequence per stimulus set and condition, so later sessions
continue where the last one stopped. The first 10 trials are easy practice trials, and 5% of the rest are easy
catch trials.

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

```
pip install -r requirements.txt
python python/analyze.py data/ab/lightness60     # accuracy against distance; refuses to mix conditions
python python/simulate.py --trials 2000          # how the placement behaves with a simulated observer
```

`python/data.py` loads a folder of sessions into arrays. Model fitting is not part of this repository.

## Tests

```
python -m pytest tests
```

- `test_task.py`, `test_placement.py`: the core, run in V8 from Python.
- `test_stimuli.py`: every set in `stimuli/index.js` against the interface, plus checks of each set.
- `test_browser.py`: whole sessions in headless Chrome with a scripted observer, checking that the data file
  records what was shown and what was answered (skipped if Chrome isn't installed).

## Layout

| path | what |
|---|---|
| `index.html` | the page; `?stimulus=<name>` chooses the set |
| `core/task.js` | the task: trial loop, display, responses, data files |
| `core/placement.js` | trial placement |
| `core/config.js` | default settings, with comments |
| `stimuli/index.js` | the list of sets |
| `stimuli/<name>/stimulus.js` | a stimulus set |
| `python/` | loading data, a quick analysis, the placement simulator |
| `tests/` | the tests |
