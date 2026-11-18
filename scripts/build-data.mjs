// Builds src/data/world.json: Natural Earth 1:50m countries (via world-atlas),
// simplified once here so the browser never has to carry or project more
// points than it can draw smoothly.
//
//   npm run data            (default keeps half the points)
//   npm run data -- 0.4     (keep more detail)

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { geoArea, geoBounds, geoCentroid } from 'd3-geo';
import { feature, mergeArcs, meshArcs, quantize } from 'topojson-client';
import { presimplify, quantile, simplify, sphericalTriangleArea } from 'topojson-simplify';

const require = createRequire(import.meta.url);
const keep = Number(process.argv[2] ?? 0.5);
const src = JSON.parse(readFileSync(require.resolve('world-atlas/countries-50m.json'), 'utf8'));

const before = src.arcs.reduce((n, a) => n + a.length, 0);
const pre = presimplify(src, sphericalTriangleArea);
// quantile() sorts weights descending, so this keeps the top `keep` fraction.
let out = simplify(pre, quantile(pre, keep));

// The globe renderer draws straight chords between points, so split long
// segments (e.g. the US–Canada border along the 49th parallel) into steps of
// at most 1° to keep them curving properly.
const MAX_STEP = 1;
out.arcs = out.arcs.map((arc) => {
  const dense = [arc[0]];
  for (let i = 1; i < arc.length; i++) {
    const [x0, y0] = arc[i - 1];
    const [x1, y1] = arc[i];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.abs(dx) > 180 ? 1 : Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / MAX_STEP);
    for (let s = 1; s < steps; s++) dense.push([x0 + (dx * s) / steps, y0 + (dy * s) / steps]);
    dense.push(arc[i]);
  }
  return dense;
});

// Keep only what the app uses; quantize + delta-encode for a small file.
delete out.transform;
delete out.objects.land;
out = quantize(out, 1e5);

// Precompute everything the app would otherwise derive at startup.
const geoms = out.objects.countries.geometries;
const isAntarctica = (g) => g.properties.name === 'Antarctica';
const r2 = (v) => Math.round(v * 100) / 100;
const down = (v) => Math.floor(v * 100) / 100;
const up = (v) => Math.ceil(v * 100) / 100;

for (const g of geoms) {
  const f = feature(out, g);
  const [[w, s], [e, n]] = geoBounds(f);
  g.properties = {
    name: g.properties.name,
    // Rounded outward so the bounds still contain the whole country.
    bounds: [[down(w), down(s)], [up(e), up(n)]],
    focus: focusPoint(f).map(r2),
  };
}
out.objects.land = mergeArcs(out, geoms);
out.objects.landFlat = mergeArcs(out, geoms.filter((g) => !isAntarctica(g)));
out.objects.borders = meshArcs(out, out.objects.countries, (a, b) => a !== b);

// Centroid of the largest polygon, so France centers on France rather than
// somewhere in the Atlantic between Paris and French Guiana.
function focusPoint(f) {
  const g = f.geometry;
  if (g.type !== 'MultiPolygon') return geoCentroid(f);
  let best = null;
  let max = -1;
  for (const coordinates of g.coordinates) {
    const poly = { type: 'Polygon', coordinates };
    const a = geoArea(poly);
    if (a > max) {
      max = a;
      best = poly;
    }
  }
  return geoCentroid(best);
}

const after = out.arcs.reduce((n, a) => n + a.length, 0);
writeFileSync(new URL('../src/data/world.json', import.meta.url), JSON.stringify(out));
console.log(`points ${before} -> ${after}`);
