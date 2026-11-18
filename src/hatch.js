// Hatching for disputed areas: solid diagonal stripes laid out in geographic
// units, so zooming makes them bigger but never adds or removes any.
//
// Spacing is scaled to each area's own size, so a small area like Palestine
// gets as many stripes as Western Sahara and reads as disputed just as
// clearly.

const STRIPES = 7; // stripes across an area's larger dimension
const WIDTH = 0.38; // stripe thickness, as a fraction of the spacing
const MAX_STEP = 0.5; // densify stripes so the globe draws them as curves

const RAD = Math.PI / 180;

// For each [[w, s], [e, n]] box: { width (degrees), lines ([[lon, lat], ...]) }.
// Stripes run along lat = lon + c ("/" on screen) and cover the whole box;
// the renderers clip them to the actual shape.
export function hatchAreas(boundsList) {
  return boundsList.map(([[w0, s0], [e0, n0]]) => {
    const size = Math.max((e0 - w0) * Math.cos(((s0 + n0) / 2) * RAD), n0 - s0);
    const spacing = size / STRIPES; // perpendicular distance between stripes
    const step = spacing * Math.SQRT2; // the same, measured along a parallel
    const pad = spacing;
    const [w, s, e, n] = [w0 - pad, s0 - pad, e0 + pad, n0 + pad];
    const lines = [];
    for (let i = Math.floor((s - e) / step); i * step <= n - w; i++) {
      const c = i * step;
      const lo = Math.max(w, s - c);
      const hi = Math.min(e, n - c);
      if (lo >= hi) continue;
      const steps = Math.max(1, Math.ceil((hi - lo) / MAX_STEP));
      const line = [];
      for (let k = 0; k <= steps; k++) {
        const lon = lo + ((hi - lo) * k) / steps;
        line.push([lon, lon + c]);
      }
      lines.push(line);
    }
    return { width: spacing * WIDTH, lines };
  });
}
