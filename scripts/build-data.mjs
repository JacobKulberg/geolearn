// Builds src/data/world.json: Natural Earth 1:50m countries (via world-atlas),
// simplified once here so the browser never has to carry or project more
// points than it can draw smoothly.
//
//   npm run data            (default keeps half the points)
//   npm run data -- 0.4     (keep more detail)

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { quantize } from 'topojson-client';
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
for (const g of out.objects.countries.geometries) g.properties = { name: g.properties.name };

const after = out.arcs.reduce((n, a) => n + a.length, 0);
writeFileSync(new URL('../src/data/world.json', import.meta.url), JSON.stringify(out));
console.log(`points ${before} -> ${after}`);
