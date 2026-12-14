// The map's shapes at every zoom: Natural Earth 1:10m shapes, borders and
// lakes in tiles (built by scripts/build-detail.mjs into public/detail/).
//
// Each level is thinned to what its zooms can show, and only the tiles in
// view are downloaded, decoded and drawn, so a frame costs about the same at
// any zoom. Until every tile in view has arrived, the map keeps drawing the
// level below (or world.json, which stands in before any have), so nothing
// ever blinks out; map.js fades from one level to the next.
//
// The deepest levels (street-level OpenStreetMap data) only exist in and
// around small places like Vatican City and Tuvalu; elsewhere the view stays
// on the deepest level that covers all of it.

import INDEX from './data/detail.json';
import { makeDrawer } from './globe.js';
import { buildFan } from './flatgl.js';

const RAD = Math.PI / 180;
const MAX_LAT = 89;
const BASE = `${import.meta.env.BASE_URL}detail/`;
// Downloads in flight at once. Panning far at a deep zoom queues more tiles
// than that; only the ones still in view when a slot frees up are fetched.
const MAX_INFLIGHT = 6;
// Decoded tiles kept around for panning back.
const KEEP = 400;
// Each level is thinned so what it leaves out is about a pixel at the next
// level's zoom, which is just enough to see: switching right there makes the
// coastlines visibly sharpen. So the map switches to a finer level from this
// fraction of its zoom, while the coarser one's error is still well under a
// pixel.
const LEAD = 0.55;
// Tiles of the next level are fetched ahead from this fraction of the zoom it
// is switched to at, so crossing the threshold usually finds them ready.
const PREFETCH = 0.7;
// A tile that failed to download (offline, say) is tried again after this
// long (ms); meanwhile the map draws a shallower level or world.json there.
const RETRY_MS = 15000;

const mercY = (lat) => -Math.log(Math.tan(Math.PI / 4 + (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * RAD) / 2));
const EMPTY = { empty: true, shapes: [], borders: [], lakes: [] };

// `disputed` lists the shape indices drawn hatched. `onLoad` runs whenever a
// tile arrives, so the map can redraw with it.
export function createDetail({ disputed, onLoad }) {
  const disputedSet = new Set(disputed);
  const unit = INDEX.unit;

  let prevPx = 0;
  const levels = INDEX.levels.map(({ minPx: built, tile, margin, has, cover }, li) => {
    // The coarse levels are closer together than 1 / LEAD: each still gets a
    // range of its own. The first is drawn at every zoom below the next.
    const minPx = li ? Math.max(built * LEAD, prevPx * 1.5) : 0;
    prevPx = minPx;
    const nx = Math.round(360 / tile);
    const ny = Math.round(180 / tile);
    let exists;
    if (typeof has === 'string') {
      // A bitmap of every tile.
      const bits = Uint8Array.from(atob(has), (ch) => ch.charCodeAt(0));
      exists = (tx, ty) => {
        const b = tx * ny + ty;
        return ((bits[b >> 3] >> (b & 7)) & 1) === 1;
      };
    } else {
      // Delta-encoded tile numbers, for a level that only covers some areas.
      let n = 0;
      const set = new Set(has.map((d) => (n += d)));
      exists = (tx, ty) => set.has(tx * ny + ty);
    }
    const covered = cover
      ? (tx, ty) => cover.some(([a, b, c, d]) => tx >= a && tx <= c && ty >= b && ty <= d)
      : () => true;
    // For culling on the globe: each tile's center as a unit vector and the
    // angle from there to its farthest point. (Levels covering only some areas
    // go by the view's bounds instead.)
    const list = [];
    for (let tx = 0; tx < nx && !cover; tx++) {
      for (let ty = 0; ty < ny; ty++) {
        if (!exists(tx, ty)) continue;
        const w = -180 + tx * tile;
        const s = -90 + ty * tile;
        const c = unitVec(w + tile / 2, s + tile / 2);
        let r = 0;
        for (const [lon, lat] of [[w, s], [w + tile, s], [w, s + tile], [w + tile, s + tile]]) {
          const p = unitVec(lon, lat);
          r = Math.max(r, Math.acos(Math.min(1, c[0] * p[0] + c[1] * p[1] + c[2] * p[2])));
        }
        list.push({ tx, ty, c, r: r + margin * RAD });
      }
    }
    return { li, minPx, tile, margin, nx, ny, exists, covered, sparse: !!cover, list };
  });

  // ---------- loading ----------

  const tiles = new Map(); // key -> decoded tile, most recently used last
  const failed = new Map(); // key -> when it failed
  const inflight = new Set();
  // key -> [level, tx, ty, priority], rebuilt as frames ask for tiles.
  let queue = new Map();

  const keyOf = (li, tx, ty) => `${li}/${tx}_${ty}`;

  function get(lv, tx, ty) {
    if (!lv.exists(tx, ty)) return EMPTY;
    const key = keyOf(lv.li, tx, ty);
    const t = tiles.get(key);
    if (t) {
      tiles.delete(key);
      tiles.set(key, t);
    }
    return t ?? null;
  }

  function want(lv, tx, ty, priority) {
    if (!lv.exists(tx, ty)) return;
    const key = keyOf(lv.li, tx, ty);
    if (tiles.has(key) || inflight.has(key) || performance.now() - (failed.get(key) ?? -Infinity) < RETRY_MS) return;
    const q = queue.get(key);
    if (!q || q[3] < priority) queue.set(key, [lv, tx, ty, priority]);
  }

  function pump() {
    while (inflight.size < MAX_INFLIGHT && queue.size) {
      let best = null;
      for (const [key, q] of queue) if (!best || q[3] > best[1][3]) best = [key, q];
      const [key, [lv, tx, ty]] = best;
      queue.delete(key);
      inflight.add(key);
      fetch(`${BASE}L${lv.li}/${tx}_${ty}.json?v=${INDEX.v}`)
        .then((r) => {
          if (!r.ok) throw new Error(`detail ${key}: HTTP ${r.status}`);
          return r.json();
        })
        .then((json) => {
          tiles.set(key, decode(json, lv, tx, ty));
          if (tiles.size > KEEP) tiles.delete(tiles.keys().next().value);
          onLoad();
        })
        .catch(() => failed.set(key, performance.now()))
        .finally(() => {
          inflight.delete(key);
          pump();
        });
    }
  }

  // Each frame starts a fresh wish list: tiles that scrolled out of view
  // before their turn came are dropped.
  function beginFrame() {
    queue = new Map();
  }

  // A level to draw in place of the one the zoom calls for (the one the map
  // is fading out of, see map.js), or null. Nothing is fetched for it: if
  // its tiles are gone, a shallower level stands in.
  let override = null;
  // The level the last view was drawn with, -1 for world.json.
  let drawn = -1;

  function decode({ s, b, l = [] }, lv, tx, ty) {
    const ring = (enc) => {
      const out = new Float64Array(enc.length);
      for (let i = 0, x = 0, y = 0; i < enc.length; i += 2) {
        x += enc[i];
        y += enc[i + 1];
        out[i] = x / unit;
        out[i + 1] = y / unit;
      }
      return out;
    };
    const shapes = s.map(([i, ...rings]) => {
      const rs = rings.map(ring);
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const r of rs) {
        for (let k = 0; k < r.length; k += 2) {
          if (r[k] < x0) x0 = r[k];
          if (r[k] > x1) x1 = r[k];
          if (r[k + 1] < y0) y0 = r[k + 1];
          if (r[k + 1] > y1) y1 = r[k + 1];
        }
      }
      return { i, rings: rs, bbox: [x0, y0, x1, y1] };
    });
    // The tile's south-west corner, which flat paths are drawn relative to.
    const origin = [-180 + tx * lv.tile, -90 + ty * lv.tile];
    return { shapes, borders: b.map(ring), lakes: l.map(ring), origin, flat: null, globe: null };
  }

  // ---------- choosing tiles ----------

  // The deepest level whose threshold `px` (CSS pixels per degree) has
  // passed, or -1 for world.json.
  function levelFor(px) {
    let li = -1;
    for (const lv of levels) if (px >= lv.minPx) li = lv.li;
    return li;
  }

  // The tiles for `px`, from the list of [tx, ty] each level wants; falls
  // back to a shallower level that is fully loaded, or null for world.json.
  // Missing tiles of the wanted level (and of the next one, close to its
  // threshold) are queued.
  function choose(px, cover) {
    const fetching = override === null;
    const target = fetching ? levelFor(px) : override;
    const next = fetching && levels[target + 1];
    const ahead = next && px >= next.minPx * PREFETCH && cover(next);
    if (ahead && ahead.every(([tx, ty]) => next.covered(tx, ty))) for (const [tx, ty] of ahead) want(next, tx, ty, 0);
    for (let li = target; li >= 0; li--) {
      const lv = levels[li];
      const out = [];
      let complete = true;
      const list = cover(lv);
      // A level that doesn't reach the whole view isn't used (or fetched).
      if (!list || !list.every(([tx, ty]) => lv.covered(tx, ty))) continue;
      for (const [tx, ty] of list) {
        const t = get(lv, tx, ty);
        if (t === null) {
          complete = false;
          if (li !== target || !fetching) break;
          want(lv, tx, ty, 1);
        } else if (!t.empty) out.push(t);
      }
      if (complete) {
        pump();
        drawn = li;
        return { level: li, tiles: out };
      }
    }
    pump();
    drawn = -1;
    return null;
  }

  // Every tile meeting lon0..lon1, lat0..lat1; longitudes may run past ±180°
  // and wrap round.
  const rectCover = (lon0, lon1, lat0, lat1) => (lv) => {
    const out = [];
    const ax = Math.floor((lon0 + 180) / lv.tile);
    const bx = Math.min(ax + lv.nx - 1, Math.floor((lon1 + 180) / lv.tile));
    const ay = Math.max(0, Math.floor((lat0 + 90) / lv.tile));
    const by = Math.min(lv.ny - 1, Math.floor((lat1 + 90) / lv.tile));
    for (let x = ax; x <= bx; x++) {
      const tx = ((x % lv.nx) + lv.nx) % lv.nx;
      for (let ty = ay; ty <= by; ty++) out.push([tx, ty]);
    }
    return out;
  };

  // Tiles that may show on a w × h screen, for a globe of `radius` px at
  // (x, y) rotated by `rot` (see rotation()). The orthographic projection
  // never stretches distances, so a tile lies within radius · r px of its
  // projected center; tiles wholly round the back are skipped too.
  const screenCover = (rot, x, y, radius, w, h) => (lv) => {
    const out = [];
    for (const t of lv.list) {
      const [e, n, d] = rot(t.c);
      if (d < 0 && Math.acos(Math.max(-1, d)) - t.r > Math.PI / 2) continue;
      const m = radius * Math.min(t.r, Math.PI / 2);
      const sx = x + radius * e;
      const sy = y - radius * n;
      if (sx + m < 0 || sx - m > w || sy + m < 0 || sy - m > h) continue;
      out.push([t.tx, t.ty]);
    }
    return out;
  };

  // ---------- flat map ----------

  // Paths in the map's Mercator space (x = lon in radians · scale, y down),
  // relative to `origin` (the tile's corner in that space), built once per
  // tile. Canvas transforms are single precision: drawn relative to the
  // world's origin, coordinates millions of pixels out would jitter at
  // street-level zooms. `disputed` is null where the tile has none.
  function flatPaths(t, scale) {
    if (t.flat) return t.flat;
    const k = RAD * scale;
    const ox = t.origin[0] * k;
    const oy = mercY(t.origin[1]) * scale;
    // Rings end on their first point, so they need no closePath().
    const add = (path, r) => {
      path.moveTo(r[0] * k - ox, mercY(r[1]) * scale - oy);
      for (let i = 2; i < r.length; i += 2) path.lineTo(r[i] * k - ox, mercY(r[i + 1]) * scale - oy);
    };
    const land = new Path2D();
    let disputedPath = null;
    const byShape = new Map();
    for (const { i, rings } of t.shapes) {
      const p = new Path2D();
      for (const r of rings) add(p, r);
      land.addPath(p);
      if (i >= 0) byShape.set(i, p);
      if (disputedSet.has(i)) (disputedPath ??= new Path2D()).addPath(p);
    }
    const borders = new Path2D();
    for (const l of t.borders) add(borders, l);
    // Lakes, or null where the tile has none.
    const lakes = t.lakes.length ? new Path2D() : null;
    for (const r of t.lakes) add(lakes, r);
    let fan = null;
    const point = (r, i, xy) => {
      xy[0] = r[2 * i] * k - ox;
      xy[1] = mercY(r[2 * i + 1]) * scale - oy;
    };
    return (t.flat = {
      origin: [ox, oy],
      land,
      borders,
      lakes,
      disputed: disputedPath,
      shape: (i) => byShape.get(i) ?? null,
      // The same shapes and lakes as triangles, for flatgl.js.
      fan: () => (fan ??= buildFan(t.shapes, t.lakes, point)),
    });
  }

  // Tiles for one copy of the flat map showing lon0..lon1, lat0..lat1, with
  // their paths for `scale` (the map's UNIT); null to draw world.json.
  function flat(px, lon0, lon1, lat0, lat1, scale) {
    const r = choose(px, rectCover(Math.max(lon0, -180), Math.min(lon1, 180), lat0, lat1));
    return r && r.tiles.map((t) => flatPaths(t, scale));
  }

  // ---------- globe ----------

  function globeData(t) {
    if (t.globe) return t.globe;
    let n = 0;
    for (const s of t.shapes) for (const r of s.rings) n += r.length / 2;
    for (const l of t.borders) n += l.length / 2;
    for (const r of t.lakes) n += r.length / 2;
    const X = new Float64Array(n);
    const Y = new Float64Array(n);
    const Z = new Float64Array(n);
    let o = 0;
    const indices = (r) => {
      const idx = new Int32Array(r.length / 2);
      for (let i = 0; i < r.length; i += 2) {
        const l = r[i] * RAD;
        const p = r[i + 1] * RAD;
        const cp = Math.cos(p);
        X[o] = cp * Math.cos(l);
        Y[o] = cp * Math.sin(l);
        Z[o] = Math.sin(p);
        idx[i / 2] = o++;
      }
      return idx;
    };
    // Each ring or line with the cap of the sphere it lies in (center c,
    // angular radius r), so the ones off the screen, round the back or too
    // small to see can be skipped without going through their points.
    const piece = (r) => {
      const idx = indices(r);
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const i of idx) {
        cx += X[i];
        cy += Y[i];
        cz += Z[i];
      }
      const m = Math.hypot(cx, cy, cz) || 1;
      cx /= m;
      cy /= m;
      cz /= m;
      let dot = 1;
      for (const i of idx) dot = Math.min(dot, cx * X[i] + cy * Y[i] + cz * Z[i]);
      return { idx, c: [cx, cy, cz], r: Math.acos(Math.max(-1, dot)) };
    };
    const shapes = t.shapes.map(({ i, rings }) => ({ i, rings: rings.map(piece) }));
    const borders = t.borders.map(piece);
    const lakes = t.lakes.map(piece);
    const E = new Float64Array(n);
    const N = new Float64Array(n);
    const D = new Float64Array(n);
    const A = new Float64Array(n);
    const draw = makeDrawer(E, N, D, A);
    const byShape = new Map(shapes.filter((s) => s.i >= 0).map((s) => [s.i, s.rings]));
    // This frame's view, for culling (see project()).
    let v = null;
    // 0 if it needn't be drawn, 2 if it's wholly in front, 1 otherwise.
    const shows = ({ c: [x0, y0, z0], r }) => {
      const { sl, cl, sp, cp, x, y, radius, w, h } = v;
      // Under a quarter of a pixel across: it couldn't be seen.
      if (radius * r < 0.125) return 0;
      const d = cp * cl * x0 + cp * sl * y0 + sp * z0;
      const fromFront = Math.acos(Math.max(-1, Math.min(1, d)));
      if (fromFront - r > Math.PI / 2) return 0;
      const e = -sl * x0 + cl * y0;
      const nn = -sp * cl * x0 - sp * sl * y0 + cp * z0;
      // The orthographic projection never stretches distances.
      const m = radius * Math.min(r, Math.PI / 2);
      const sx = x + radius * e;
      const sy = y - radius * nn;
      if (sx + m < 0 || sx - m > w || sy + m < 0 || sy - m > h) return 0;
      // A margin for the points between the cap's center and its edge.
      return fromFront + r < Math.PI / 2 - 0.01 ? 2 : 1;
    };
    const fill = (ctx, rings) => {
      for (const r of rings) {
        const s = shows(r);
        if (s === 2) draw.frontRing(ctx, r.idx);
        else if (s) draw.ring(ctx, r.idx, false);
      }
    };
    return (t.globe = {
      project(sl, cl, sp, cp, x, y, radius, w, h) {
        v = { sl, cl, sp, cp, x, y, radius, w, h };
        draw.view(x, y, radius);
        const nx = -sp * cl;
        const ny = -sp * sl;
        const dx = cp * cl;
        const dy = cp * sl;
        for (let i = 0; i < n; i++) {
          const x0 = X[i];
          const y0 = Y[i];
          const z0 = Z[i];
          const e = -sl * x0 + cl * y0;
          const nn = nx * x0 + ny * y0 + cp * z0;
          const d = dx * x0 + dy * y0 + sp * z0;
          E[i] = e;
          N[i] = nn;
          D[i] = d;
          // Only read for points round the back (see makeDrawer).
          if (d <= 0) A[i] = Math.atan2(-nn, e);
        }
      },
      fillLand(ctx) {
        for (const s of shapes) fill(ctx, s.rings);
      },
      fillShape(ctx, i) {
        const rings = byShape.get(i);
        if (rings) fill(ctx, rings);
      },
      fillDisputed(ctx) {
        for (const s of shapes) if (disputedSet.has(s.i)) fill(ctx, s.rings);
      },
      strokeBorders(ctx) {
        for (const l of borders) if (shows(l)) draw.line(ctx, l.idx);
      },
      fillLakes(ctx) {
        fill(ctx, lakes);
      },
    });
  }

  // Tiles for the globe centered on [lon, lat] with radius `radius` px at
  // (x, y) on a w × h screen; projected and ready to draw, or null to draw
  // world.json. `bbox` ([lon0, lon1, lat0, lat1], or null while the rim is in
  // view) bounds what's on screen, for the levels that only cover some areas.
  function globe(px, lon, lat, x, y, radius, w, h, bbox) {
    const l = lon * RAD;
    const p = lat * RAD;
    const [sl, cl, sp, cp] = [Math.sin(l), Math.cos(l), Math.sin(p), Math.cos(p)];
    // A unit vector to view space: east, north, depth (> 0 in front).
    const rot = ([x0, y0, z0]) => [
      -sl * x0 + cl * y0,
      -sp * cl * x0 - sp * sl * y0 + cp * z0,
      cp * cl * x0 + cp * sl * y0 + sp * z0,
    ];
    const screen = screenCover(rot, x, y, radius, w, h);
    const inBox = bbox && rectCover(...bbox);
    const r = choose(px, (lv) => (lv.sparse ? inBox && inBox(lv) : screen(lv)));
    if (!r) return null;
    return r.tiles.map((t) => {
      const g = globeData(t);
      g.project(sl, cl, sp, cp, x, y, radius, w, h);
      return g;
    });
  }

  // ---------- hit testing ----------

  // The shape index under [lon, lat] at zoom `px`: -1 for none, or undefined
  // when no tile for it is loaded (so the caller uses world.json).
  function shapeAt(px, [lon, lat]) {
    for (let li = levelFor(px); li >= 0; li--) {
      const lv = levels[li];
      const tx = Math.min(lv.nx - 1, Math.floor((lon + 180) / lv.tile));
      const ty = Math.min(lv.ny - 1, Math.floor((lat + 90) / lv.tile));
      if (!lv.covered(tx, ty)) continue;
      const t = get(lv, tx, ty);
      if (!t) continue;
      for (const s of t.shapes) {
        if (s.i < 0) continue;
        const [x0, y0, x1, y1] = s.bbox;
        if (lon < x0 || lon > x1 || lat < y0 || lat > y1) continue;
        if (inside(s.rings, lon, lat)) return s.i;
      }
      return -1;
    }
    return undefined;
  }

  // Whether [lon, lat] has street-level detail (the levels that only cover
  // some areas), so the map may zoom in that far there.
  const sparse = levels.find((lv) => lv.sparse);
  function streetLevelAt([lon, lat]) {
    if (!sparse) return false;
    const tx = Math.floor((((lon + 180) % 360) + 360) % 360 / sparse.tile);
    const ty = Math.floor((lat + 90) / sparse.tile);
    return sparse.covered(tx, ty);
  }

  // [shape, lon, lat] for small places: the middle of their real shape, where
  // their dot should go (world.json's `focus` comes from a coarser one).
  const focus = INDEX.focus ?? [];

  return {
    setOverride: (li) => (override = li),
    drawnLevel: () => drawn,
    beginFrame,
    levelFor,
    flat,
    globe,
    shapeAt,
    streetLevelAt,
    focus,
  };
}

function unitVec(lon, lat) {
  const l = lon * RAD;
  const p = lat * RAD;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

// Even-odd point in polygon over all of a shape's rings in the tile.
function inside(rings, x, y) {
  let c = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const yi = r[i + 1];
      const yj = r[j + 1];
      if (yi > y !== yj > y && x < ((r[j] - r[i]) * (y - yi)) / (yj - yi) + r[i]) c = !c;
    }
  }
  return c;
}
