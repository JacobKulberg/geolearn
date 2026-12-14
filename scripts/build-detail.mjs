// Builds public/detail/ and src/data/detail.json: full-resolution Natural
// Earth 1:10m country shapes and borders, cut into tiles, for drawing the map
// zoomed in, plus street-level OpenStreetMap detail in and around small
// places (Vatican City, Tuvalu, ...; see hires.mjs).
//
//   npm run detail
//
// world.json (1:50m, simplified) draws the whole world quickly but looks
// coarse up close. Past a zoom threshold the app switches to these tiles
// instead, and only downloads and draws the tiles in view, so the extra
// detail costs nothing until it is on screen. Each level is simplified just
// enough to be invisible at the zooms it covers, so the number of points in
// view stays about the same however far in the map is.
//
// Output:
//   src/data/detail.json  bundled with the app: { v, unit, levels }, each
//                     level { minPx, tile, margin, has } where `has` is a
//                     base64 bitmap of which tiles exist (x-major from
//                     -180°, then y from -90°), so empty sea is never
//                     requested; `v` is a hash of all tiles for cache busting.
//                     The street-level levels only cover some areas: they
//                     add `cover`, rectangles of tiles [x0, y0, x1, y1]
//                     (inclusive), and list `has` as delta-encoded tile
//                     numbers (x · rows + y) instead. `focus` lists
//                     [shape, lon, lat]: where small places' dots go
//   public/detail/L<n>/<x>_<y>.json  one tile: { s: [[shape, ring, ...], ...], b: [line, ...],
//                     l: [ring, ...] }
//     shape   index into world.json's shapes (countries, disputed,
//             territories, other: the order map.js uses), or -1 for land
//             that is none of them
//     b, l    borders and lakes; l is left out when empty
//     ring    a closed ring, line an open line, both as delta-encoded
//             [lon, lat, dlon, dlat, ...] in units of 1e-5 degrees
// Tiles with nothing in them are not written.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { geoArea, geoCentroid, geoContains } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import { topology } from 'topojson-server';
import { planarTriangleArea, presimplify, simplify } from 'topojson-simplify';
import { createRequire } from 'node:module';
import { fullName } from '../src/names.js';
import { geometryOps, loadHires } from './hires.mjs';
import { splitMorocco } from './western-sahara.mjs';

const require = createRequire(import.meta.url);

const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
const CACHE = new URL('../.cache/', import.meta.url);
const OUT = new URL('../public/detail/', import.meta.url);
const hash = createHash('sha256');

// Zoom is measured in CSS pixels per degree. Each level's points are thinned until the largest removed
// detail is about a pixel at the top of its range (the next level's minPx),
// and are at most `step` degrees apart so the globe draws long straight
// borders as curves. Tiles overlap their neighbors by `margin` degrees, a
// pixel or more at the level's lowest zoom, so no hairline seams show
// between them. A tile is about half a screen across at its level's deepest
// zoom, so little is projected that ends up off screen.
// (A chord of θ radians on a globe of radius R px bows R·θ²/8 px from the
// arc, so `step` keeps that under half a pixel at each level's deepest zoom.)
// The first two cover the zooms world.json used to be drawn at (the globe as
// it first opens), so the map is drawn from the same 1:10m shapes at every
// zoom and never changes source as it zooms; world.json only stands in until
// they arrive.
const LEVELS = [
  { minPx: 4, tile: 90, step: 3 },
  { minPx: 8, tile: 45, step: 2.5 },
  { minPx: 16, tile: 30, step: 2 },
  { minPx: 26, tile: 20, step: 1.5 },
  { minPx: 45, tile: 10, step: 1 },
  { minPx: 100, tile: 5, step: 0.5 },
  { minPx: 250, tile: 2.5, step: 0.25 },
];
const UNIT = 1e5;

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

// ---------- which shape each feature belongs to ----------

const world = JSON.parse(readFileSync(new URL('../src/data/world.json', import.meta.url), 'utf8'));
const { countries, disputed, territories, other } = world.objects;
const coarse = [...countries.geometries, ...disputed.geometries, ...territories.geometries, ...other.geometries];
const shapeByName = new Map(coarse.map((g, i) => [g.properties.name, i]));
const coarseFeatures = coarse.map((g) => feature(world, g));

// Natural Earth names that changed since world-atlas's copy.
const RENAMED = { 'North Macedonia': 'Macedonia' };

const src = await load('ne_10m_admin_0_countries.geojson');
const features = [];
const extras = [];
for (const f of src.features) {
  const name = RENAMED[f.properties.NAME] ?? f.properties.NAME;
  if (!f.geometry) continue;
  if (name === 'Morocco') {
    const [north, south] = splitMorocco(f.geometry);
    features.push({ shape: shapeByName.get('Morocco'), geometry: north });
    features.push({ shape: shapeByName.get('W. Sahara'), geometry: south });
  } else if (shapeByName.has(name)) {
    features.push({ shape: shapeByName.get(name), geometry: f.geometry });
  } else {
    extras.push({ name, geometry: f.geometry });
  }
}

// Places 1:10m has and the overview map doesn't (Baikonur, Guantanamo Bay,
// Cyprus's buffer zone and bases, Bir Tawil, ...) go to whichever shape covers
// most of them there, so the two scales agree on who owns what. The rest
// (Gibraltar, Clipperton, Scarborough Reef, ...) are drawn as land that
// belongs to no shape (-1), like the overview's sea: nothing to hover.
for (const { name, geometry } of extras) {
  const pts = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).flat(2);
  const stride = Math.max(1, Math.floor(pts.length / 60));
  const votes = new Map();
  for (let i = 0; i < pts.length; i += stride) {
    const at = coarseFeatures.findIndex((f) => geoContains(f, pts[i]));
    if (at >= 0) votes.set(at, (votes.get(at) ?? 0) + 1);
  }
  // Coastal places (Guantanamo Bay) have half their outline in what the
  // overview calls sea.
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  const shape = best && best[1] * stride * 5 >= pts.length ? best[0] : -1;
  features.push({ shape, geometry });
  console.log(`${name} -> ${shape < 0 ? 'land only' : coarse[shape].properties.name}`);
}
for (const [name, i] of shapeByName) {
  if (!features.some((f) => f.shape === i)) throw new Error(`no 1:10m shape for ${name}`);
}

// ---------- geometry helpers ----------

const shapeOf = (g) => g.properties.shape;

const ringArea = (r) => {
  let a = 0;
  for (let i = 0, n = r.length - 1; i < n; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return a / 2;
};

// Splits segments longer than `step` degrees.
function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / step);
    for (let s = 1; s < n; s++) out.push([x0 + ((x1 - x0) * s) / n, y0 + ((y1 - y0) * s) / n]);
    out.push(pts[i]);
  }
  return out;
}

// Sutherland–Hodgman against a box. Concave rings come out with zero-width
// bridges along the box edge, which don't change the fill or hit testing.
function clipRing(ring, [x0, y0, x1, y1]) {
  const edges = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  let pts = ring.slice(0, -1);
  for (const [inside, cross] of edges) {
    if (!pts.length) break;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (inside(a)) {
        out.push(a);
        if (!inside(b)) out.push(cross(a, b));
      } else if (inside(b)) {
        out.push(cross(a, b));
      }
    }
    pts = out;
  }
  return pts.length >= 3 ? [...pts, pts[0]] : null;
}

// Liang–Barsky per segment; returns the pieces of the line inside the box.
function clipLine(line, [x0, y0, x1, y1]) {
  const out = [];
  let cur = null;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const dx = bx - ax;
    const dy = by - ay;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]]) {
      if (p === 0) {
        if (q < 0) ok = false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
      }
    }
    if (!ok || t0 > t1) {
      cur = null;
      continue;
    }
    const a = t0 === 0 ? line[i - 1] : [ax + t0 * dx, ay + t0 * dy];
    const b = t1 === 1 ? line[i] : [ax + t1 * dx, ay + t1 * dy];
    if (!cur) out.push((cur = [a]));
    cur.push(b);
    if (t1 < 1) cur = null;
  }
  return out;
}

function encode(pts) {
  const out = [];
  let px = 0;
  let py = 0;
  for (const [lon, lat] of pts) {
    const x = Math.round(lon * UNIT);
    const y = Math.round(lat * UNIT);
    if (out.length && x === px && y === py) continue;
    out.push(out.length ? x - px : x, out.length ? y - py : y);
    px = x;
    py = y;
  }
  return out;
}

const bboxOf = (pts) => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
};

// ---------- levels ----------

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const index = [];

// Builds levels from a presimplified topology of { shape } features. With
// `cover` (rectangles of tiles, [tx0, ty0, tx1, ty1] inclusive, on the first
// level's grid), only tiles inside it are written and the level lists them
// sparsely: elsewhere the app uses the level above.
// The last level is thinned for `finalPx` (0: keep every point). With
// `dropTiny`, rings too small to see at a level are left out of it. `water`
// is a presimplified topology of lakes (see below).
function buildLevels(levels, pre, { cover = null, finalPx = 0, dropTiny = false, water = null } = {}) {
  for (const [k, { minPx, tile, step }] of levels.entries()) {
    const li = index.length;
    const next = levels[k + 1];
    // A removed point's triangle is at most a couple of square pixels at the
    // top of the range.
    const minWeight = next ? 2 / next.minPx ** 2 : finalPx ? 1 / finalPx ** 2 : 0;
    const margin = Math.ceil((1.5 / minPx) * 1e5) / 1e5;
    // Rings smaller than about half a pixel at the level's lowest zoom
    // (thousands of islets in Åland or the Maldives) are left out: they
    // couldn't be seen, and would otherwise each keep a few points. The
    // next level has them. The last level has no next one, so it keeps every
    // ring that shows at the deepest zoom it's drawn at.
    const tiny = dropTiny ? (0.5 / (next ? minPx : finalPx || minPx)) ** 2 : 0;
    const ringOf = (topo, refs) => feature(topo, { type: 'Polygon', arcs: [refs] }).geometry.coordinates[0];
    let simple = simplify(pre, minWeight);

    // Rings big enough to see but simplified down to a sliver keep a few more
    // points, enough to keep their shape.
    for (let pass = 0; ; pass++) {
      const broken = new Set();
      for (const g of simple.objects.units.geometries) {
        const polys = g.type === 'Polygon' ? [g.arcs] : g.type === 'MultiPolygon' ? g.arcs : [];
        for (const rings of polys) {
          for (const refs of rings) {
            if (new Set(ringOf(simple, refs).map(String)).size >= 3) continue;
            if (Math.abs(ringArea(ringOf(pre, refs))) < tiny) continue;
            for (const a of refs) broken.add(a < 0 ? ~a : a);
          }
        }
      }
      if (!broken.size) break;
      if (pass === 5) throw new Error('could not repair simplified rings');
      for (const i of broken) {
        const arc = pre.arcs[i];
        // Every point on later passes, if a few weren't enough.
        const step = pass < 2 ? Math.max(1, Math.floor(arc.length / 6)) : 1;
        for (let j = 0; j < arc.length; j += step) arc[j][2] = Infinity;
      }
      simple = simplify(pre, minWeight);
    }

    // Rings per shape, exteriors one way round and holes the other, so a
    // nonzero fill of any set of shapes is right (South Africa round Lesotho).
    const rings = [];
    for (const g of simple.objects.units.geometries) {
      const geom = feature(simple, g).geometry;
      if (!geom) continue;
      const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
      for (const poly of polys) {
        poly.forEach((ring, ri) => {
          if (Math.abs(ringArea(ring)) < tiny || new Set(ring.map(String)).size < 3) return;
          if (ri === 0 ? ringArea(ring) < 0 : ringArea(ring) > 0) ring = ring.slice().reverse();
          const pts = densify(ring, step);
          rings.push({ shape: shapeOf(g), pts, bbox: bboxOf(pts) });
        });
      }
    }
    const borders = mesh(simple, simple.objects.units, (a, b) => a !== b && shapeOf(a) !== shapeOf(b))
      .coordinates.map((l) => {
        const pts = densify(l, step);
        return { pts, bbox: bboxOf(pts) };
      });

    // Lakes, thinned the same way. A lake simplified to a sliver
    // is just left out: unlike a place, there's nothing to hover.
    const lakes = [];
    if (water) {
      const ws = simplify(water, minWeight);
      for (const g of ws.objects.units.geometries) {
        const geom = feature(ws, g).geometry;
        if (!geom) continue;
        const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
        for (const poly of polys) {
          poly.forEach((ring, ri) => {
            if (Math.abs(ringArea(ring)) < tiny || new Set(ring.map(String)).size < 3) return;
            if (ri === 0 ? ringArea(ring) < 0 : ringArea(ring) > 0) ring = ring.slice().reverse();
            const pts = densify(ring, step);
            lakes.push({ pts, bbox: bboxOf(pts) });
          });
        }
      }
    }

    const nx = Math.round(360 / tile);
    const ny = Math.round(180 / tile);
    // Cover rectangles on this level's grid.
    const scale = cover ? Math.round(levels[0].tile / tile) : 1;
    const rects = cover?.map(([a, b, c, d]) => [a * scale, b * scale, (c + 1) * scale - 1, (d + 1) * scale - 1]);
    const covered = (tx, ty) => !rects || rects.some(([a, b, c, d]) => tx >= a && tx <= c && ty >= b && ty <= d);
    const tiles = new Map();
    const tileOf = (tx, ty) => {
      const key = `${tx}_${ty}`;
      if (!tiles.has(key)) tiles.set(key, { shapes: new Map(), borders: [], lakes: [] });
      return tiles.get(key);
    };
    const box = (tx, ty) => [
      -180 + tx * tile - margin,
      -90 + ty * tile - margin,
      -180 + (tx + 1) * tile + margin,
      -90 + (ty + 1) * tile + margin,
    ];
    const span = ([x0, y0, x1, y1]) => [
      Math.max(0, Math.floor((x0 + 180 - margin) / tile)),
      Math.max(0, Math.floor((y0 + 90 - margin) / tile)),
      Math.min(nx - 1, Math.floor((x1 + 180 + margin) / tile)),
      Math.min(ny - 1, Math.floor((y1 + 90 + margin) / tile)),
    ];

    let points = 0;
    for (const r of rings) {
      const [ax, ay, bx, by] = span(r.bbox);
      for (let tx = ax; tx <= bx; tx++) {
        for (let ty = ay; ty <= by; ty++) {
          if (!covered(tx, ty)) continue;
          const clipped = clipRing(r.pts, box(tx, ty));
          if (!clipped) continue;
          // Clipping draws long straight runs along the tile edge.
          const enc = encode(densify(clipped, step));
          if (enc.length < 6) continue;
          const t = tileOf(tx, ty);
          if (!t.shapes.has(r.shape)) t.shapes.set(r.shape, []);
          t.shapes.get(r.shape).push(enc);
          points += enc.length / 2;
        }
      }
    }
    for (const r of lakes) {
      const [ax, ay, bx, by] = span(r.bbox);
      for (let tx = ax; tx <= bx; tx++) {
        for (let ty = ay; ty <= by; ty++) {
          if (!covered(tx, ty)) continue;
          const clipped = clipRing(r.pts, box(tx, ty));
          if (!clipped) continue;
          const enc = encode(densify(clipped, step));
          if (enc.length < 6) continue;
          tileOf(tx, ty).lakes.push(enc);
          points += enc.length / 2;
        }
      }
    }
    for (const l of borders) {
      const [ax, ay, bx, by] = span(l.bbox);
      for (let tx = ax; tx <= bx; tx++) {
        for (let ty = ay; ty <= by; ty++) {
          if (!covered(tx, ty)) continue;
          for (const piece of clipLine(l.pts, box(tx, ty))) {
            const enc = encode(piece);
            if (enc.length < 4) continue;
            tileOf(tx, ty).borders.push(enc);
            points += enc.length / 2;
          }
        }
      }
    }

    const dir = new URL(`L${li}/`, OUT);
    mkdirSync(dir);
    let bytes = 0;
    let biggest = 0;
    const written = [];
    for (const [key, t] of [...tiles].sort(([a], [b]) => a.localeCompare(b))) {
      if (!t.shapes.size && !t.borders.length && !t.lakes.length) continue;
      const json = JSON.stringify({
        s: [...t.shapes].map(([s, rs]) => [s, ...rs]),
        b: t.borders,
        ...(t.lakes.length && { l: t.lakes }),
      });
      writeFileSync(new URL(`${key}.json`, dir), json);
      hash.update(`L${li}/${key}:${json}`);
      const [tx, ty] = key.split('_').map(Number);
      written.push(tx * ny + ty);
      bytes += json.length;
      biggest = Math.max(biggest, json.length);
    }
    written.sort((a, b) => a - b);
    let has;
    if (rects) {
      // Sparse: delta-encoded tile numbers.
      has = written.map((n, i) => (i ? n - written[i - 1] : n));
    } else {
      const bits = new Uint8Array(Math.ceil((nx * ny) / 8));
      for (const n of written) bits[n >> 3] |= 1 << (n & 7);
      has = Buffer.from(bits).toString('base64');
    }
    index.push({ minPx, tile, margin, has, ...(rects && { cover: rects }) });
    console.log(
      `L${li}: ${written.length} tiles, ${points} points, ${Math.round(bytes / 1024)} KB (largest tile ${Math.round(biggest / 1024)} KB)`,
    );
  }
}

// ---------- street-level detail for small places ----------

// Places smaller than SMALL degrees across (as a square of the same area)
// get three more levels from OpenStreetMap data (see hires.mjs), in and
// around them: enough room round each that the screen is filled with it
// from the first of those levels' zooms. Everywhere else stops at 1:10m.
const SMALL = 0.3;
// They start where 1:10m runs out (MAX_PX in map.js), and PAD is half a
// screen there.
const HIRES = [
  { minPx: 1000, tile: 0.25, step: 0.05 },
  { minPx: 2500, tile: 0.125, step: 0.03 },
  { minPx: 6000, tile: 0.0625, step: 0.02 },
];
// The app's deepest zoom there (STREET_MAX_PX in map.js): OpenStreetMap has
// many more points than show even then, so the last level is thinned to it.
const HIRES_MAX_PX = 120000;
const PAD = 0.75;

// ISO 3166-1 alpha-2 code -> shape, through the flag codes in info.json.
const info = JSON.parse(readFileSync(new URL('../src/data/info.json', import.meta.url), 'utf8'));
const cca2 = new Map(
  JSON.parse(readFileSync(require.resolve('world-countries/countries.json'), 'utf8')).map((c) => [c.cca3, c.cca2]),
);
const shapeByCode = new Map();
coarse.forEach((g, i) => {
  const flag = info[fullName(g.properties.name)]?.flag;
  const code = flag && cca2.get(flag.toUpperCase());
  if (code) shapeByCode.set(code, i);
});
// Codes Overture splits out that the app counts as part of another place:
// two for one territory, France's Caribbean departments, and the Caribbean
// Netherlands (Bonaire, Sint Eustatius, Saba).
for (const [code, name] of [
  ['CC', 'Indian Ocean Ter.'],
  ['CX', 'Indian Ocean Ter.'],
  ['GP', 'France'],
  ['MQ', 'France'],
  ['BQ', 'Netherlands'],
  ['XE', 'Netherlands'],
  ['XS', 'Netherlands'],
]) {
  shapeByCode.set(code, shapeByName.get(name));
}

const t = HIRES[0].tile;
const hx = Math.round(360 / t);
const hy = Math.round(180 / t);
const want = new Set();
for (const f of features) {
  if (f.shape < 0 || coarse[f.shape].properties.size >= SMALL) continue;
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  for (const poly of polys) {
    const [x0, y0, x1, y1] = bboxOf(poly[0]);
    for (let tx = Math.floor((x0 - PAD + 180) / t); tx <= Math.floor((x1 + PAD + 180) / t); tx++) {
      for (let ty = Math.floor((y0 - PAD + 90) / t); ty <= Math.floor((y1 + PAD + 90) / t); ty++) {
        if (ty >= 0 && ty < hy) want.add(`${((tx % hx) + hx) % hx}_${ty}`);
      }
    }
  }
}
// Tiles into rectangles: grow each from a wanted tile across whole columns
// and rows of wanted tiles, so the areas don't overlap and stay few.
const rects = [];
const left = new Set(want);
for (const key of [...want].sort()) {
  if (!left.has(key)) continue;
  const [tx, ty] = key.split('_').map(Number);
  let x1 = tx;
  while (left.has(`${x1 + 1}_${ty}`)) x1++;
  let y1 = ty;
  const rowFree = (y) => {
    for (let x = tx; x <= x1; x++) if (!left.has(`${x}_${y}`)) return false;
    return true;
  };
  while (rowFree(y1 + 1)) y1++;
  for (let x = tx; x <= x1; x++) for (let y = ty; y <= y1; y++) left.delete(`${x}_${y}`);
  rects.push([tx, ty, x1, y1]);
}
const areas = rects.map(([a, b, c, d]) => [-180 + a * t, -90 + b * t, -180 + (c + 1) * t, -90 + (d + 1) * t]);
console.log(`street-level detail: ${want.size} tiles in ${areas.length} areas`);

const hires = await loadHires(areas, CACHE);
const unknown = new Set();
const hiresFeatures = hires.map(({ code, geometry }) => {
  const shape = shapeByCode.get(code) ?? -1;
  if (shape < 0) unknown.add(code);
  return { type: 'Feature', properties: { shape }, geometry };
});
if (unknown.size) console.log(`land only (no place in the app): ${[...unknown].join(' ')}`);

// Inside the street-level areas the 1:10m levels are drawn from the
// OpenStreetMap shapes too, for every place there, simplified to each level.
// Natural Earth has Tuvalu's atolls as a few blobs and Vatican City as a 110 m
// square round St Peter's (so the dot and capital star would sit off the real
// place), and its borders and coasts run differently from OpenStreetMap's
// (France and Spain round Andorra): zooming in to street level would visibly
// swap one for the other. Outside the areas it stays Natural Earth; the two
// meet at the areas' edges, at least half a screen from any small place at the
// zoom where street-level detail starts.
const asFeature = ({ shape, geometry }) => ({ type: 'Feature', properties: { shape }, geometry });
const polysOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
const multi = (gs) => ({ type: 'MultiPolygon', coordinates: gs.flatMap(polysOf) });
const osmShape = new Map(); // small shape -> its OpenStreetMap geometry
const osmAny = new Map(); // shape (or -1) -> its OpenStreetMap land in the areas
for (const f of hiresFeatures) {
  const i = f.properties.shape;
  osmAny.set(i, [...(osmAny.get(i) ?? []), f.geometry]);
  if (i >= 0 && coarse[i].properties.size < SMALL) osmShape.set(i, multi(osmAny.get(i)));
}
const boxesMeeting = ([x0, y0, x1, y1]) =>
  areas
    .filter(([a, b, c, d]) => x0 < c && x1 > a && y0 < d && y1 > b)
    .map(([a, b, c, d]) => ({ type: 'Polygon', coordinates: [[[a, b], [c, b], [c, d], [a, d], [a, b]]] }));
const ringsBbox = (g) => bboxOf(polysOf(g).flatMap((p) => p[0]));
const touched = new Set(osmAny.keys());
for (const f of features) if (boxesMeeting(ringsBbox(f.geometry)).length) touched.add(f.shape);

const ops = await geometryOps();
const neFeatures = features.filter((f) => !touched.has(f.shape)).map(asFeature);
for (const i of touched) {
  // Land-only pieces (-1) one by one: there's no place to join them into.
  const own = features.filter((f) => f.shape === i).map((f) => f.geometry);
  const parts = [];
  for (const g of i < 0 ? own : [multi(own)]) {
    const outside = await ops.difference(g, ...boxesMeeting(ringsBbox(g)));
    if (outside) parts.push(outside);
  }
  const osm = osmAny.get(i) ?? [];
  // Joined, so a place doesn't get a seam along the areas' edges.
  const geometry = i < 0 ? multi([...parts, ...osm]) : osm.length ? await ops.union(...parts, ...osm) : parts[0];
  if (geometry) neFeatures.push(asFeature({ shape: i, geometry: structuredClone(geometry) }));
}
ops.close();
console.log(
  `drawn from OpenStreetMap in the street-level areas at every level: ${osmShape.size} small places, and ` +
    [...touched].filter((i) => i >= 0 && !osmShape.has(i)).map((i) => coarse[i].properties.name).join(', '),
);

// Where small places' dots go (and the map centers when one is picked): the
// middle of their real shape, not of Natural Earth's (build-data's `focus`).
// The centroid of the largest polygon, or if that falls outside it (a
// crescent), the point inside farthest from its edge.
const focus = [];
for (const [i, g] of osmShape) {
  const polys = polysOf(g).map((coordinates) => ({ type: 'Polygon', coordinates }));
  const main = polys.reduce((a, b) => (geoArea(b) > geoArea(a) ? b : a));
  let p = geoCentroid(main);
  if (!geoContains(main, p)) p = innermost(main);
  focus.push([i, ...p.map((v) => Math.round(v * 1e5) / 1e5)]);
}

// A point well inside a polygon: the best of a grid over its bounds, by
// distance to the nearest edge (planar, which is fine at these sizes).
function innermost(poly) {
  const ring = poly.coordinates[0];
  const [x0, y0, x1, y1] = bboxOf(ring);
  let best = null;
  let bestD = -1;
  for (let gx = 0; gx <= 40; gx++) {
    for (let gy = 0; gy <= 40; gy++) {
      const p = [x0 + ((x1 - x0) * gx) / 40, y0 + ((y1 - y0) * gy) / 40];
      if (!geoContains(poly, p)) continue;
      let d = Infinity;
      for (const r of poly.coordinates) {
        for (let k = 1; k < r.length; k++) d = Math.min(d, segmentDistance(p, r[k - 1], r[k]));
      }
      if (d > bestD) [best, bestD] = [p, d];
    }
  }
  return best ?? ring[0];
}
function segmentDistance([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// Lakes from Natural Earth 1:10m, drawn over the land. The countries still
// cover them, so hovering one picks its country. Kept apart from the
// countries' topology so they don't change how it simplifies.
const waterFeatures = (await load('ne_10m_lakes.geojson')).features
  .filter((f) => f.geometry)
  .map((f) => ({ type: 'Feature', properties: {}, geometry: f.geometry }));
const water = presimplify(topology({ units: { type: 'FeatureCollection', features: waterFeatures } }), planarTriangleArea);

// No quantization: keep full precision. Shared borders become shared arcs, so
// simplifying never opens a gap between neighbors.
const topo = topology({ units: { type: 'FeatureCollection', features: neFeatures } });
// The last 1:10m level is thinned to the app's zoom limit away from
// street-level detail (MAX_PX in map.js), which is past anything Natural Earth
// has but not the islands' OpenStreetMap shapes.
buildLevels(LEVELS, presimplify(topo, planarTriangleArea), { finalPx: 1000, dropTiny: true, water });

const hiresTopo = topology({ units: { type: 'FeatureCollection', features: hiresFeatures } });
buildLevels(HIRES, presimplify(hiresTopo, planarTriangleArea), {
  cover: rects,
  finalPx: HIRES_MAX_PX,
  dropTiny: true,
  water,
});

const v = hash.digest('hex').slice(0, 10);
writeFileSync(new URL('../src/data/detail.json', import.meta.url), JSON.stringify({ v, unit: UNIT, focus, levels: index }));
