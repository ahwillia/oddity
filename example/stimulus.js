// Example stimulus set: uniform colour discs in the (a*, b*) plane of CIELAB at a fixed lightness.
//
// This is a template to copy, and it shows most of the interface (see core/task.js and the README). It is NOT a
// calibrated colour experiment: the colours are converted to sRGB and shown on whatever display the browser has,
// so (a*, b*) are nominal. A real colour experiment needs the display's measured primaries and gamma here.
//
// Box coordinates: a* = radius * x, b* = radius * y, with x, y in [-1, 1]. The background is the grey of the
// same lightness. The lightness and radius are chosen so that every point of the box is inside the sRGB gamut.
window.STIMULUS = (() => {
  const RADIUS = { 50: 20, 60: 20, 70: 25 };             // largest in-gamut a*, b* range (+-) at each lightness
  const M = [[3.2404542, -1.5371385, -0.4985314], [-0.9692660, 1.8760108, 0.0415560], [0.0556434, -0.2040259, 1.0572252]];
  const WHITE = [0.95047, 1.0, 1.08883];                  // D65
  const finv = t => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
  // CIELAB -> linear sRGB (fraction of display white per channel)
  function labToLinear(L, a, b) {
    const fy = (L + 16) / 116, xyz = [WHITE[0] * finv(fy + a / 500), WHITE[1] * finv(fy), WHITE[2] * finv(fy - b / 200)];
    return M.map(row => row[0] * xyz[0] + row[1] * xyz[1] + row[2] * xyz[2]);
  }
  const lab = (xy, opt) => { const r = RADIUS[opt.lightness]; return { L: +opt.lightness, a: r * xy[0], b: r * xy[1] }; };

  return {
    name: "color-patches",
    version: "color-patches-1",
    title: "Colour odd-one-out",
    size: 128,
    axes: ["a*", "b*"],
    config: { gamma: "srgb", interleaved: { alpha: 0.25 } },
    background: opt => labToLinear(+opt.lightness, 0, 0),      // the grey of the same lightness
    options: [
      { id: "lightness", label: "Lightness L*", choices: [[50, "50"], [60, "60"], [70, "70"]], value: 70 },
    ],
    condition: opt => `L*=${opt.lightness} | radius=${RADIUS[opt.lightness]}`,
    instructions: () => "On each trial you will see three coloured discs. Two of them are the same colour and one is different.",
    // Nothing is shared between the three images of a trial, so there is no trial().
    image(xy, k, context, opt) {
      const c = lab(xy, opt), rgb = labToLinear(c.L, c.a, c.b);
      return { uniform: rgb, log: { rgb: rgb.map(v => Math.round(v * 1e6) / 1e6) } };
    },
    describe: (xy, opt) => lab(xy, opt),
    info: opt => ({ space: "CIELAB (D65) -> sRGB, uncalibrated", lightness: +opt.lightness, radius: RADIUS[opt.lightness] }),
    // What the images of each condition should be (shown on the start screen; index.html?check=1 lists them all).
    // The session will not start if this browser makes different images. Update these when the stimuli change.
    fingerprints: {
      "L*=50 | radius=20": "ccc59e6b9830f5f5",
      "L*=60 | radius=20": "a6c1ea8fd878138f",
      "L*=70 | radius=25": "362f370cb1d9a33c",
    },
    _labToLinear: labToLinear,
  };
})();
