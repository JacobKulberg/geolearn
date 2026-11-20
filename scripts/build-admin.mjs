// Builds src/data/admin.json: for each place on the map, the lines between
// its states/provinces and where its capital(s) are. The app draws these when
// a place is selected.
//
//   npm run admin           (default keeps 12% of the points)
//   npm run admin -- 0.2    (keep more detail)
//
// Sources (Natural Earth 1:10m, downloaded once into .cache/):
//   admin-1 states and provinces  polygons; the lines are their shared edges
//   populated places              capital coordinates
//
// Output, keyed by the display names the app uses:
//   { lines: [[x0, y0, dx, dy, ...], ...], capitals: [[name, lon, lat], ...],
//     fine: "<file>" }
// Line coordinates are hundredths of a degree, delta-encoded after the first
// point. Those lines are simplified to stay small, since every place's ship
// in one file; zoomed in, the app draws the same lines at full detail from
// public/admin/<fine>, one file per place (named by its content hash, so it
// never goes stale), in the same format but in units of 1e-5 degrees.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { meshArcs } from 'topojson-client';
import { topology } from 'topojson-server';
import { presimplify, quantile, simplify, sphericalTriangleArea } from 'topojson-simplify';

const keep = Number(process.argv[2] ?? 0.12);
const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
const CACHE = new URL('../.cache/', import.meta.url);

async function load(file) {
  const path = new URL(file, CACHE);
  if (!existsSync(path)) {
    mkdirSync(CACHE, { recursive: true });
    console.log(`downloading ${file}`);
    const r = await fetch(`${NE}/${file}`);
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
    writeFileSync(path, Buffer.from(await r.arrayBuffer()));
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

// The app's places, by ISO code (info.json's flag code is the lowercase cca3).
const info = JSON.parse(readFileSync(new URL('../src/data/info.json', import.meta.url), 'utf8'));
const nameByCode = new Map(Object.entries(info).map(([name, { flag }]) => [flag.toUpperCase(), name]));
// Natural Earth codes that differ from ISO.
const ALIAS = { KOS: 'UNK', SDS: 'SSD', PSX: 'PSE', SAH: 'ESH' };
const placeOf = (code) => nameByCode.get(ALIAS[code] ?? code);

// Where Natural Earth's first level is much finer than what a country calls
// its states or provinces (France's departments, Italy's provinces), merge it
// into the level above. The UK goes by its four nations.
const GROUP = {
  GBR: 'geonunit',
  FRA: 'region', ITA: 'region', ESP: 'region', SVN: 'region', LVA: 'region',
  PHL: 'region', UGA: 'region', MKD: 'region', AZE: 'region', MLT: 'region',
  KOS: 'region', GIN: 'region', BFA: 'region', LKA: 'region', MWI: 'region',
};

// ---------- lines ----------

const admin1 = await load('ne_10m_admin_1_states_provinces.geojson');
const features = admin1.features
  .filter((f) => f.geometry && placeOf(f.properties.adm0_a3))
  .map((f, i) => {
    const p = f.properties;
    const by = GROUP[p.adm0_a3];
    return {
      type: 'Feature',
      // Each unit gets its own key unless it's grouped; a group with no value
      // falls back to the unit itself.
      properties: { place: placeOf(p.adm0_a3), unit: (by && p[by]) || `#${i}` },
      geometry: f.geometry,
    };
  });

// topology() rewrites the features it is given, so the full-detail one below
// gets its own copy.
const fineFeatures = structuredClone(features);
const topo = topology({ units: { type: 'FeatureCollection', features } }, 1e6);
const pre = presimplify(topo, sphericalTriangleArea);
const simple = simplify(pre, quantile(pre, keep));

// Full detail: unquantized, so nothing is rounded.
const fineTopo = topology({ units: { type: 'FeatureCollection', features: fineFeatures } });

// Every arc between two units of the same place. Coastlines (a === b) and
// international borders are already drawn by the map.
const groupByPlace = (topo) => {
  const byPlace = new Map();
  for (const g of topo.objects.units.geometries) {
    const place = g.properties.place;
    if (!byPlace.has(place)) byPlace.set(place, []);
    byPlace.get(place).push(g);
  }
  return byPlace;
};
const byPlace = groupByPlace(simple);

function encode(line, scale = 100) {
  const out = [];
  let px = 0;
  let py = 0;
  for (const p of line) {
    const x = Math.round(p[0] * scale);
    const y = Math.round(p[1] * scale);
    if (out.length && x === px && y === py) continue;
    out.push(out.length ? x - px : x, out.length ? y - py : y);
    px = x;
    py = y;
  }
  return out.length >= 4 ? out : null;
}

const places = {};
let points = 0;
for (const [place, geoms] of byPlace) {
  const mesh = meshArcs(simple, { type: 'GeometryCollection', geometries: geoms }, (a, b) =>
    a !== b && a.properties.unit !== b.properties.unit,
  );
  const lines = mesh.arcs.length ? merge(mesh.arcs.map((refs) => decodeArc(refs))).map((l) => encode(l)).filter(Boolean) : [];
  if (!lines.length) continue;
  points += lines.reduce((n, l) => n + l.length / 2, 0);
  places[place] = { lines };
}

// Full-detail lines, one file per place.
const FINE = new URL('../public/admin/', import.meta.url);
rmSync(FINE, { recursive: true, force: true });
mkdirSync(FINE, { recursive: true });
let finePoints = 0;
for (const [place, geoms] of groupByPlace(fineTopo)) {
  if (!places[place]) continue;
  const mesh = meshArcs(fineTopo, { type: 'GeometryCollection', geometries: geoms }, (a, b) =>
    a !== b && a.properties.unit !== b.properties.unit,
  );
  const lines = merge(mesh.arcs.map((refs) => decodeArc(refs, fineTopo))).map((l) => encode(l, 1e5)).filter(Boolean);
  const json = JSON.stringify(lines);
  const file = `${createHash('sha256').update(json).digest('hex').slice(0, 12)}.json`;
  writeFileSync(new URL(file, FINE), json);
  places[place].fine = file;
  finePoints += lines.reduce((n, l) => n + l.length / 2, 0);
}

// meshArcs returns arc references; turn them into coordinates.
function decodeArc(refs, topo = simple) {
  // presimplify has already decoded the arcs to plain coordinates; the
  // unquantized topology has them as plain coordinates too.
  const pts = [];
  for (const ref of refs) {
    let coords = topo.arcs[ref < 0 ? ~ref : ref].map(([x, y]) => [x, y]);
    if (ref < 0) coords = coords.reverse();
    pts.push(...(pts.length ? coords.slice(1) : coords));
  }
  return pts;
}

// Joins lines that meet end to end, so a border between two provinces is
// drawn as one stroke instead of a dozen short pieces.
function merge(lines) {
  const key = (p) => `${p[0]},${p[1]}`;
  const ends = new Map();
  const add = (k, i) => ends.set(k, [...(ends.get(k) ?? []), i]);
  lines.forEach((l, i) => {
    add(key(l[0]), i);
    add(key(l.at(-1)), i);
  });
  const used = new Set();
  const out = [];
  // Only join where exactly two lines meet: at a junction of three or more
  // provinces, the lines stay apart.
  const next = (k, from) => {
    const at = ends.get(k);
    if (at?.length !== 2) return -1;
    const j = at[0] === from ? at[1] : at[0];
    return used.has(j) ? -1 : j;
  };
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    let line = lines[i];
    for (const forward of [true, false]) {
      let cur = i;
      for (;;) {
        const end = forward ? line.at(-1) : line[0];
        const j = next(key(end), cur);
        if (j < 0) break;
        used.add(j);
        let l = lines[j];
        if (forward) {
          if (key(l[0]) !== key(end)) l = [...l].reverse();
          line = [...line, ...l.slice(1)];
        } else {
          if (key(l.at(-1)) !== key(end)) l = [...l].reverse();
          line = [...l.slice(0, -1), ...line];
        }
        cur = j;
      }
    }
    out.push(line);
  }
  return out;
}

// ---------- capitals ----------

const fold = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z]/g, '');
const cities = (await load('ne_10m_populated_places_simple.geojson')).features.map((f) => f.properties);

// Capitals Natural Earth spells differently (a name to look up) or doesn't
// have (coordinates), by place.
const CAPITAL = {
  'San Marino': 'San Marino',
  Mongolia: 'Ulaanbaatar',
  Kiribati: 'Tarawa',
  Grenada: "Saint George's",
  Andorra: 'Andorra',
  'Western Sahara': [-13.2, 27.15],
  'Northern Mariana Islands': [145.75, 15.18],
  'U.S. Virgin Islands': [-64.93, 18.34],
  Anguilla: [-63.05, 18.22],
  'British Virgin Islands': [-64.62, 18.43],
  Guernsey: [-2.54, 49.46],
  Jersey: [-2.11, 49.19],
  // Abandoned after the 1997 eruption, but still the capital in law.
  Montserrat: [-62.22, 16.71],
  'Saint Helena': [-5.72, -15.93],
  'Turks and Caicos Islands': [-71.14, 21.46],
  'Sint Maarten': [-63.05, 18.03],
  'Norfolk Island': [167.95, -29.06],
  'Hong Kong': [114.16, 22.28],
  // Ngerulmud is in Melekeok state, a couple of km from the town.
  Palau: 'Melekeok',
  Guam: 'Agana',
  Nauru: [166.92, -0.55],
  'British Indian Ocean Territory': [72.41, -7.31],
  'Pitcairn Islands': [-130.1, -25.07],
  'South Georgia and the South Sandwich Islands': [-36.51, -54.28],
  'French Southern and Antarctic Lands': [70.22, -49.35],
  'Saint Barthélemy': [-62.85, 17.9],
  'Saint Martin': [-63.08, 18.07],
  'Saint Pierre and Miquelon': [-56.18, 46.78],
  'Wallis and Futuna': [-176.17, -13.28],
  'Christmas Island and Cocos Islands': [105.68, -10.42],
  'Åland': [19.93, 60.1],
};

const missing = [];
for (const [place, { flag, capital }] of Object.entries(info)) {
  const code = flag.toUpperCase();
  const caps = [];
  for (const cap of capital) {
    // Every place needing a fix has a single capital.
    const alias = CAPITAL[place];
    if (Array.isArray(alias)) {
      caps.push([cap, ...alias]);
      continue;
    }
    const want = fold(alias ?? cap);
    const named = (c) => [c.name, c.nameascii, c.namealt, c.ls_name].some((n) => n && fold(n) === want);
    const inPlace = (c) => [c.adm0_a3, c.sov_a3, c.gu_a3].some((a) => a && (ALIAS[a] ?? a) === code);
    const hits = cities.filter((c) => named(c) && inPlace(c));
    // A territory's capital may be filed under its sovereign; take the one
    // that is a capital, then the most populous.
    const best = hits.sort((a, b) => Number(/capital/i.test(b.featurecla)) - Number(/capital/i.test(a.featurecla)) || b.pop_max - a.pop_max)[0];
    if (best) caps.push([cap, round(best.longitude), round(best.latitude)]);
    else missing.push(`${cap} (${place})`);
  }
  if (!caps.length) continue;
  (places[place] ??= { lines: [] }).capitals = caps;
}
// About 10 m: a capital's star has to land inside places as small as
// Vatican City.
function round(v) {
  return Math.round(v * 1e4) / 1e4;
}

writeFileSync(new URL('../src/data/admin.json', import.meta.url), JSON.stringify(places));
const size = JSON.stringify(places).length;
console.log(
  `${Object.values(places).filter((p) => p.lines.length).length} places with provinces, ${points} points ` +
    `(${finePoints} at full detail), ` +
    `${Object.values(places).filter((p) => p.capitals).length} with capitals, ${Math.round(size / 1024)} KB`,
);
if (missing.length) console.log(`no capital found for: ${missing.join(', ')}`);
