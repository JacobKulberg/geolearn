// Builds src/data/world.json: Natural Earth 1:50m countries (via world-atlas),
// simplified once here so the browser never has to carry or project more
// points than it can draw smoothly.
//
//   npm run data            (default keeps half the points)
//   npm run data -- 0.4     (keep more detail)
//
// Output objects:
//   countries  the 196 countries the app counts (hoverable)
//   disputed   disputed areas, hoverable and drawn hatched
//   territories  dependencies, hoverable, each with `of`: the country it
//              belongs to
//   other      places that are neither countries nor anyone's territory
//              (Antarctica), hoverable
//   land, landFlat, borders  merged fill and border mesh over everything
//   lakes      Natural Earth 1:50m lakes, drawn as water over the land (the
//              countries still cover them, so a lake hovers as its country)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { geoArea, geoBounds, geoCentroid } from 'd3-geo';
import { feature, mergeArcs, meshArcs, neighbors, quantize } from 'topojson-client';
import { topology } from 'topojson-server';
import { presimplify, quantile, simplify, sphericalTriangleArea } from 'topojson-simplify';
import { splitMorocco } from './western-sahara.mjs';

const require = createRequire(import.meta.url);
const keep = Number(process.argv[2] ?? 0.5);
const load = (file) => JSON.parse(readFileSync(require.resolve(`world-atlas/${file}`), 'utf8'));

// ---------- what is what ----------

// Sovereign states (UN members and Vatican) plus Taiwan and Kosovo are
// countries. These are disputed areas instead: hoverable, but hatched and
// listed separately.
const DISPUTED = new Set(['W. Sahara', 'N. Cyprus', 'Somaliland', 'Siachen Glacier', 'Palestine']);

// Dependencies and territories: not counted as countries, but hoverable, and
// labeled with the country they belong to.
const US = 'United States of America';
const UK = 'United Kingdom';
const TERRITORIES = {
  'American Samoa': US, Guam: US, 'N. Mariana Is.': US, 'Puerto Rico': US, 'U.S. Virgin Is.': US,
  Anguilla: UK, Bermuda: UK, 'Br. Indian Ocean Ter.': UK, 'British Virgin Is.': UK,
  'Cayman Is.': UK, 'Falkland Is.': UK, Guernsey: UK, 'Isle of Man': UK, Jersey: UK,
  Montserrat: UK, 'Pitcairn Is.': UK, 'S. Geo. and the Is.': UK, 'Saint Helena': UK,
  'Turks and Caicos Is.': UK,
  'Fr. Polynesia': 'France', 'Fr. S. Antarctic Lands': 'France', 'New Caledonia': 'France',
  'St-Barthélemy': 'France', 'St-Martin': 'France', 'St. Pierre and Miquelon': 'France',
  'Wallis and Futuna Is.': 'France',
  Aruba: 'Netherlands', 'Curaçao': 'Netherlands', 'Sint Maarten': 'Netherlands',
  'Ashmore and Cartier Is.': 'Australia', 'Heard I. and McDonald Is.': 'Australia',
  'Indian Ocean Ter.': 'Australia', 'Norfolk Island': 'Australia',
  'Cook Is.': 'New Zealand', Niue: 'New Zealand',
  'Faeroe Is.': 'Denmark', Greenland: 'Denmark',
  'Hong Kong': 'China', Macao: 'China',
  'Åland': 'Finland',
};

// Hoverable, but neither a country nor a territory.
const OTHER = ['Antarctica'];

// Not counted as countries.
const NOT_COUNTRIES = new Set(['Antarctica', ...Object.keys(TERRITORIES)]);

// ---------- source shapes ----------

const src50 = load('countries-50m.json');
const features = feature(src50, src50.objects.countries).features.map((f) => ({
  type: 'Feature',
  properties: { name: f.properties.name },
  geometry: f.geometry,
}));
const byName = (n) => {
  const f = features.find((x) => x.properties.name === n);
  if (!f) throw new Error(`unknown feature: ${n}`);
  return f;
};
for (const n of [...DISPUTED, ...NOT_COUNTRIES]) byName(n);

// Tuvalu is missing from the 1:50m set; borrow its atolls from 1:10m.
{
  const src10 = load('countries-10m.json');
  const g = src10.objects.countries.geometries.find((x) => x.properties.name === 'Tuvalu');
  features.push({ type: 'Feature', properties: { name: 'Tuvalu' }, geometry: feature(src10, g).geometry });
}

// Western Sahara: see western-sahara.mjs.
{
  const morocco = byName('Morocco');
  const [north, south] = splitMorocco(morocco.geometry);
  morocco.geometry = north;
  features.push({ type: 'Feature', properties: { name: 'W. Sahara', part: true }, geometry: south });
}

// ---------- lakes ----------

const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
async function loadNE(file) {
  const path = new URL(`../.cache/${file}`, import.meta.url);
  if (!existsSync(path)) {
    mkdirSync(new URL('./', path), { recursive: true });
    console.log(`downloading ${file}`);
    const r = await fetch(`${NE}/${file}`);
    if (!r.ok) throw new Error(`Natural Earth: HTTP ${r.status}`);
    writeFileSync(path, Buffer.from(await r.arrayBuffer()));
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

const lakes = (await loadNE('ne_50m_lakes.geojson')).features
  .filter((f) => f.geometry)
  .map((f) => ({ type: 'Feature', properties: {}, geometry: windD3(f.geometry) }));

// Outer rings clockwise and holes (islands) counter-clockwise, as d3 and the
// globe renderer take them.
function windD3(g) {
  const fix = (rings) =>
    rings.map((r, i) => {
      const big = geoArea({ type: 'Polygon', coordinates: [r] }) > 2 * Math.PI;
      return big === (i === 0) ? r.slice().reverse() : r;
    });
  if (g.type === 'Polygon') return { type: 'Polygon', coordinates: fix(g.coordinates) };
  return { type: 'MultiPolygon', coordinates: g.coordinates.map(fix) };
}

// ---------- topology + simplification ----------

const src = topology({ countries: { type: 'FeatureCollection', features } });
const before = src.arcs.reduce((n, a) => n + a.length, 0);
const pre = presimplify(src, sphericalTriangleArea);
// quantile() sorts weights descending, so this keeps the top `keep` fraction.
const minWeight = quantile(pre, keep);
// Simplification can strip a tiny island down to a single point (Tuvalu,
// Nauru and the Maldives vanished this way, and Monaco's coast too), or leave
// a few points that wind the wrong way, which d3 then fills as the whole
// globe minus the island. Keep every point of such rings and simplify again.
function simplifyRepaired(pre) {
  let out = simplify(pre, minWeight);
  for (let pass = 0; ; pass++) {
    const broken = brokenRingArcs(out);
    if (!broken.size) return out;
    if (pass === 3) throw new Error('could not repair simplified rings');
    for (const i of broken) for (const p of pre.arcs[i]) p[2] = Infinity;
    out = simplify(pre, minWeight);
  }
}
let out = simplifyRepaired(pre);

// Lakes are simplified as much, but on their own, so the countries come out
// the same with them as without. Their arcs go after the countries'.
{
  const water = simplifyRepaired(
    presimplify(
      topology({ lakes: { type: 'FeatureCollection', features: lakes } }),
      sphericalTriangleArea,
    ),
  );
  const off = out.arcs.length;
  const shift = (refs) => (Array.isArray(refs) ? refs.map(shift) : refs < 0 ? ~(~refs + off) : refs + off);
  out.objects.lakes = water.objects.lakes;
  for (const g of water.objects.lakes.geometries) g.arcs = shift(g.arcs);
  out.arcs.push(...water.arcs);
}

// Indices of the arcs making up any ring that is degenerate (fewer than three
// distinct points) or, for an outer ring, wound inside out.
function brokenRingArcs(topo) {
  const arcs = new Set();
  const objects = Object.values(topo.objects).filter((o) => o.type === 'GeometryCollection');
  for (const g of objects.flatMap((o) => o.geometries)) {
    // Antarctica wraps the pole, so its outer ring legitimately encloses more
    // than a hemisphere.
    if (g.properties?.name === 'Antarctica') continue;
    const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
    const coords = feature(topo, g).geometry;
    const cpolys = coords.type === 'Polygon' ? [coords.coordinates] : coords.coordinates;
    polys.forEach((rings, pi) =>
      rings.forEach((ringArcs, ri) => {
        const ring = cpolys[pi][ri];
        const distinct = new Set(ring.map(String)).size;
        const flipped = ri === 0 && geoArea({ type: 'Polygon', coordinates: [ring] }) > 2 * Math.PI;
        if (distinct < 3 || flipped) for (const a of ringArcs) arcs.add(a < 0 ? ~a : a);
      }),
    );
  }
  return arcs;
}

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
out = quantize(out, 1e5);

// ---------- grouping ----------

const all = out.objects.countries.geometries;
const nameOf = (g) => g.properties.name;
const isAntarctica = (g) => nameOf(g) === 'Antarctica';

// Pieces sharing a name (Western Sahara's two halves) become one shape.
function group(names) {
  return names.map((n) => {
    const parts = all.filter((g) => nameOf(g) === n);
    return parts.length === 1 ? parts[0] : { ...mergeArcs(out, parts), properties: { name: n } };
  });
}
const unique = (gs) => [...new Set(gs.map(nameOf))];
const countries = group(unique(all.filter((g) => !DISPUTED.has(nameOf(g)) && !NOT_COUNTRIES.has(nameOf(g)))));
const disputed = group([...DISPUTED]);
const territories = group(Object.keys(TERRITORIES));
// Natural Earth stores Antarctica's mainland with the polar band as the first
// ring and the coast second, but the globe renderer takes the first ring as the
// outline. Merging puts the rings in the same order as the land shape.
const other = OTHER.map((n) => ({ ...mergeArcs(out, all.filter((g) => nameOf(g) === n)), properties: { name: n } }));
if (countries.length !== 196) throw new Error(`expected 196 countries, got ${countries.length}`);
for (const owner of new Set(Object.values(TERRITORIES))) {
  if (!countries.some((g) => nameOf(g) === owner)) throw new Error(`unknown country: ${owner}`);
}

// Where each place's dot goes and the map centers when it's picked comes from
// Natural Earth's full-precision 1:10m shapes (to about 10 m), not the
// simplified ones above: for a place as small as Vatican City those are off
// by a couple of kilometers, which puts its dot outside it.
const NE_FILE = new URL('../.cache/ne_10m_admin_0_countries.geojson', import.meta.url);
if (!existsSync(NE_FILE)) {
  mkdirSync(new URL('./', NE_FILE), { recursive: true });
  console.log('downloading ne_10m_admin_0_countries.geojson');
  const r = await fetch(`${NE}/ne_10m_admin_0_countries.geojson`);
  if (!r.ok) throw new Error(`Natural Earth: HTTP ${r.status}`);
  writeFileSync(NE_FILE, Buffer.from(await r.arrayBuffer()));
}
const precise = new Map();
for (const f of JSON.parse(readFileSync(NE_FILE, 'utf8')).features) {
  // Renamed since world-atlas's copy.
  const name = f.properties.NAME === 'North Macedonia' ? 'Macedonia' : f.properties.NAME;
  if (f.geometry) precise.set(name, f.geometry);
}
// Cut the same way as above.
{
  const [north, south] = splitMorocco(precise.get('Morocco'));
  const ws = precise.get('W. Sahara');
  const polys = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
  precise.set('Morocco', north);
  precise.set('W. Sahara', { type: 'MultiPolygon', coordinates: [...polys(ws), ...polys(south)] });
}

// Precompute everything the app would otherwise derive at startup.
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const down = (v) => Math.floor(v * 100) / 100;
const up = (v) => Math.ceil(v * 100) / 100;
// Island countries (no land border with anything) and microstates get a dot in the app
// when they're too small to see.
const shown = [...countries, ...disputed, ...territories, ...other];
const bordered = neighbors(shown);
const MICROSTATE = 0.2; // degrees across; Andorra is the largest at 0.18
for (const [i, g] of shown.entries()) {
  const f = feature(out, g);
  const [[w, s], [e, n]] = geoBounds(f);
  const owner = TERRITORIES[nameOf(g)];
  g.properties = {
    name: nameOf(g),
    ...(owner && { of: owner }),
    // Rounded outward so the bounds still contain the whole country.
    bounds: [[down(w), down(s)], [up(e), up(n)]],
    focus: focusPoint(precise.has(nameOf(g)) ? { type: 'Feature', geometry: precise.get(nameOf(g)) } : f).map(r4),
    // Side of a square with the same area, in degrees. The app draws a dot for
    // shapes that would be only a few pixels across at the current zoom.
    size: Math.round((Math.sqrt(geoArea(f)) / (Math.PI / 180)) * 1000) / 1000,
  };
  // Only the 196 countries get dots, not territories or disputed areas.
  if (countries.includes(g)) g.properties.dot = bordered[i].length === 0 || g.properties.size < MICROSTATE;
}

// Land and borders cover everything, counted or not. Western Sahara's two
// halves are compared by name, so no border is drawn between them.
const everything = { type: 'GeometryCollection', geometries: all };
const lakeGeoms = out.objects.lakes.geometries;
out.objects = {
  countries: { type: 'GeometryCollection', geometries: countries },
  disputed: { type: 'GeometryCollection', geometries: disputed },
  territories: { type: 'GeometryCollection', geometries: territories },
  other: { type: 'GeometryCollection', geometries: other },
  land: mergeArcs(out, all),
  landFlat: mergeArcs(out, all.filter((g) => !isAntarctica(g))),
  borders: meshArcs(out, everything, (a, b) => a !== b && nameOf(a) !== nameOf(b)),
  lakes: { type: 'MultiPolygon', arcs: lakeGeoms.flatMap((g) => (g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [])) },
};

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
console.log(`points ${before} -> ${after}, ${countries.length} countries, ${disputed.length} disputed, ${territories.length} territories, ${other.length} other`);
