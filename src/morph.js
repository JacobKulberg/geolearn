// The map partway between the globe and Mercator, for folding one into the
// other.
//
// The flat map is a sheet wrapped onto a sphere. At fold 0 the sheet is
// equirectangular and the sphere's radius matches it, so wrapping it is
// exactly the globe. As the fold goes to 1 the sphere's curvature drops to
// zero while the sheet turns into Mercator, so the globe opens out into the
// flat map: the far side unrolls in from the left and right edges.
//
// Each frame: sheet coordinates (u = longitude from the center, v = latitude
// easing into Mercator y), wrapped onto a sphere of radius L / c (c = 1 -
// fold) as angles c·u and c·v, tilted so the center faces the viewer, then
// projected orthographically. As c goes to 0 that tends to (L·u, L·v): flat.
//
// Rings are unwrapped in longitude (when built), so shapes across the far meridian
// (Russia, Fiji) stay whole instead of splitting at the sheet's edge.

import { decodeArcs, makeDrawer } from './globe.js';
import { hatchAreas } from './hatch.js';

const RAD = Math.PI / 180;
const TAU = 2 * Math.PI;
const MAX_LAT = 89 * RAD;
const mercY = (p) => Math.log(Math.tan(Math.PI / 4 + Math.max(-MAX_LAT, Math.min(MAX_LAT, p)) / 2));
// Below this curvature the sphere is drawn as the plane it has become.
const FLAT_C = 1e-4;

export function createMorphRenderer(topo) {
  const arcs = decodeArcs(topo);

  // Every ring and line is its own run of vertices, unwrapped from its first.
  const seqs = [];
  function addSeq(refs) {
    const raw = [];
    refs.forEach((ref, j) => {
      const arc = ref < 0 ? arcs[~ref].slice().reverse() : arcs[ref];
      for (let m = j === 0 ? 0 : 1; m < arc.length; m++) raw.push(arc[m]);
    });
    return addPoints(raw);
  }
  // A ring or line given as [lon, lat] points.
  function addPoints(raw) {
    const pts = [];
    let prev = NaN;
    for (let [lon, lat] of raw) {
      if (prev === prev) {
        while (lon - prev > 180) lon -= 360;
        while (lon - prev < -180) lon += 360;
      }
      pts.push([lon, lat]);
      prev = lon;
    }
    // A ring round a pole (Antarctica) unwraps into an open strip: close it
    // along the pole instead of straight back across.
    const span = pts[pts.length - 1][0] - pts[0][0];
    if (Math.abs(span) > 180) {
      const pole = pts[0][1] < 0 ? -89 : 89;
      pts.push([pts[pts.length - 1][0], pole], [pts[0][0], pole], pts[0]);
    }
    seqs.push(pts);
    return seqs.length - 1;
  }
  const polys = (geom) => (geom.type === 'Polygon' ? [geom.arcs] : geom.type === 'MultiPolygon' ? geom.arcs : []);
  // Holes are unwrapped next to their outer ring, which they share a world
  // copy with when drawn (see project()).
  const midLon = (pts) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const [lon] of pts) {
      lo = Math.min(lo, lon);
      hi = Math.max(hi, lon);
    }
    return (lo + hi) / 2;
  };
  const shapeOf = (geom) =>
    polys(geom).map((p) => {
      const rings = p.map(addSeq);
      const at = midLon(seqs[rings[0]]);
      for (const s of rings.slice(1)) {
        const shift = Math.round((at - midLon(seqs[s])) / 360) * 360;
        if (shift) seqs[s] = seqs[s].map(([lon, lat]) => [lon + shift, lat]);
      }
      return rings;
    });
  const land = shapeOf(topo.objects.landFlat);
  const borders = topo.objects.borders.arcs.map(addSeq);
  const lakes = shapeOf(topo.objects.lakes);
  // Every hoverable shape, in the order map.js and globe.js index them.
  const { countries: cs, disputed: ds, territories: ts, other: os } = topo.objects;
  const shapes = [...cs.geometries, ...ds.geometries, ...ts.geometries, ...os.geometries].map(shapeOf);
  const disputed = shapes.slice(cs.geometries.length, cs.geometries.length + ds.geometries.length).flat();
  const antarctica = shapes.slice(shapes.length - os.geometries.length).flat();
  const hatch = hatchAreas(ds.geometries.map((g) => g.properties.bounds)).map(({ width, lines }) => ({
    width,
    lines: lines.map(addPoints),
  }));

  // The graticule, in sheet longitude already: parallels run across the
  // whole sheet; meridians are placed for the center each frame.
  const parallels = [];
  for (let lat = -80; lat <= 80; lat += 10) {
    const line = [];
    for (let lon = -180; lon <= 180; lon += 5) line.push([lon, lat]);
    parallels.push(seqs.push(line) - 1);
  }
  const meridians = [];

  for (let lon = -180; lon < 180; lon += 10) {
    const line = [];
    for (let lat = -80; lat <= 80; lat += 5) line.push([lon, lat]);
    meridians.push(seqs.push(line) - 1);
  }
  const isParallel = new Uint8Array(seqs.length);
  for (const s of parallels) isParallel[s] = 1;

  let n = 0;
  for (const s of seqs) n += s.length;
  const LON = new Float64Array(n);
  const LAT = new Float64Array(n);
  const MY = new Float64Array(n);
  const start = new Int32Array(seqs.length);
  const mid = new Float64Array(seqs.length);
  const LO = new Float64Array(seqs.length);
  const HI = new Float64Array(seqs.length);
  // How far each sequence reaches north or south, as a latitude and as
  // Mercator y (both radians), for culling what's off the screen.
  const VLAT = new Float64Array(seqs.length);
  const VMY = new Float64Array(seqs.length);
  // Southmost and northmost latitude (radians), for culling what's round
  // the back.
  const SLAT = new Float64Array(seqs.length);
  const NLAT = new Float64Array(seqs.length);
  const idx = [];
  let o = 0;
  seqs.forEach((pts, s) => {
    start[s] = o;
    let lo = Infinity;
    let hi = -Infinity;
    let far = 0;
    let south = Infinity;
    let north = -Infinity;
    for (const [lon, lat] of pts) {
      south = Math.min(south, lat);
      north = Math.max(north, lat);
      LON[o] = lon * RAD;
      LAT[o] = lat * RAD;
      MY[o] = mercY(lat * RAD);
      lo = Math.min(lo, lon);
      hi = Math.max(hi, lon);
      far = Math.max(far, Math.abs(lat));
      o++;
    }
    SLAT[s] = south * RAD;
    NLAT[s] = north * RAD;
    VLAT[s] = far * RAD;
    VMY[s] = Math.abs(mercY(far * RAD));
    mid[s] = ((lo + hi) / 2) * RAD;
    LO[s] = lo * RAD;
    HI[s] = hi * RAD;
    idx.push(Int32Array.from({ length: pts.length }, (_, m) => start[s] + m));
  });

  // Coarser copies of every sequence, for a map small enough that most of
  // the full data would be under a pixel: points nearer than `tol` degrees
  // to the last one kept are left out (the ends always stay). The fold is
  // only on screen for a second, but every point it keeps costs a rotation
  // and a projection with trig each frame, which is what made it stutter on
  // phones. Distances are in plain degrees, unscaled by latitude, so the
  // tolerance holds on the Mercator end too, where high latitudes stretch.
  const LODS = [0.6, 0.32, 0.1, 0.03].map((tol) => ({
    tol,
    idx: seqs.map((pts, s) => {
      const out = [start[s]];
      let [lx, ly] = pts[0];
      for (let m = 1; m < pts.length - 1; m++) {
        const [x, y] = pts[m];
        if ((x - lx) ** 2 + (y - ly) ** 2 < tol * tol) continue;
        out.push(start[s] + m);
        lx = x;
        ly = y;
      }
      if (pts.length > 1) out.push(start[s] + pts.length - 1);
      return Int32Array.from(out);
    }),
  }));
  // Points closer than this on screen (CSS px) can go: a little over a
  // pixel, since the fold is always moving.
  const LOD_PX = 1.2;
  // The sequences as drawn this frame: a coarser copy, or the full data.
  let cur = idx;

  const E = new Float64Array(n);
  const N = new Float64Array(n);
  const D = new Float64Array(n);
  const A = new Float64Array(n);
  const OUT = new Uint8Array(n);
  const draw = makeDrawer(E, N, D, A);
  // A sequence projected already this frame (for the same copy) isn't
  // projected again: a country is filled for its color, then again to clip
  // its province lines or hatching to.
  const seen = new Float64Array(seqs.length);
  const seenOut = new Int32Array(seqs.length);
  let frameNo = 0;

  // The view: center [lon, lat] (degrees) pinned at screen point (x, y),
  // length scale L (px per radian), fold 0 (globe) to 1 (Mercator).
  let lon0 = 0;
  let c = 1;
  let e = 0;
  let L = 1;
  let R = 1;
  let ct = 1;
  let st = 0;
  let vc = 0;
  let px = 0;
  let py = 0;
  let width = Infinity;
  // The part of the sheet that's drawn: |u| <= uMax, |c·v| <= π/2 (past
  // that it would lap over a pole). While the globe is round, uMax is one
  // world (|u| <= π), so every place shows once and the far side opens as a
  // gap; other copies would run round the back and meet the far edge out of
  // step. Once the sheet is flat enough that a copy fits on the front
  // (c < 1/2), they come in as far as the rim (|c·u| <= π/2), side by side
  // as on the flat map, never lapping round the back.
  let uMax = Infinity;
  let vMax = Infinity;

  function view(v) {
    frameNo++;
    lon0 = v.lon * RAD;
    e = v.fold;
    c = 1 - e;
    L = v.scale;
    const p0 = v.lat * RAD;
    // The tilt that brings the center to the front.
    vc = (1 - e) * p0 + e * mercY(p0);
    ct = Math.cos(c * vc);
    st = Math.sin(c * vc);
    R = c > FLAT_C ? L / c : L;
    // L is px per radian of the sheet at the center.
    const pxPerDeg = L * RAD;
    cur = LODS.find((lod) => lod.tol * pxPerDeg <= LOD_PX)?.idx ?? idx;
    uMax = c > FLAT_C ? Math.max(Math.PI, Math.PI / 2 / c) : Infinity;
    vMax = c > FLAT_C ? Math.PI / 2 / c : Infinity;
    px = v.x;
    py = v.y;
    width = v.width ?? Infinity;
    draw.view(px, py, R);
  }

  // Fills the buffers for one sequence, shifted by `copy` worlds. Returns -1
  // if it lies wholly off the drawn part of the sheet. Otherwise,
  // for a fill, points past its edge are clamped onto it (the overlap folds
  // away to nothing) and it returns 0; for a line they're flagged in OUT and
  // it returns how many there were.
  // A hole passes its polygon's outer ring as `outer`: it's placed in the
  // same world copy as that ring and is never culled on its own. Placed by
  // its own middle, a hole whose middle is far from its ring's (the Caspian
  // in Eurasia) lands a world away for some centers, and a culled hole would
  // be drawn from whatever an earlier frame left in the buffers; either way
  // the land fill would cover it.
  function project(s, copy, isLine = false, outer = -1) {
    const key = frameNo * 64 + (copy + 8) * 2 + (isLine ? 1 : 0);
    if (seen[s] === key) return seenOut[s];
    seen[s] = key;
    return (seenOut[s] = projectNow(s, copy, isLine, outer));
  }
  function projectNow(s, copy, isLine, outer) {
    // Parallels already span the sheet; everything else goes to the copy of
    // the world nearest the center, plus `copy`.
    const at = outer < 0 ? s : outer;
    const off = isParallel[s] ? 0 : (Math.round((lon0 - mid[at]) / TAU) + copy) * TAU - lon0;
    if (outer < 0) {
      if (LO[s] + off > uMax || HI[s] + off < -uMax) return -1;
      if (c < 0.5 && offScreen(LO[s] + off, HI[s] + off, (1 - e) * VLAT[s] + e * VMY[s])) return -1;
      if (behind(LO[s] + off, HI[s] + off, s)) return -1;
    }
    const ids = cur[s];
    const flat = c <= FLAT_C;
    let out = 0;
    for (let k = 0, m = ids.length; k < m; k++) {
      const i = ids[k];
      let u = LON[i] + off;
      let v = (1 - e) * LAT[i] + e * MY[i];
      if (u > uMax || u < -uMax || v > vMax || v < -vMax) {
        if (isLine) {
          OUT[i] = 1;
          out++;
          continue;
        }
        u = Math.max(-uMax, Math.min(uMax, u));
        v = Math.max(-vMax, Math.min(vMax, v));
      } else if (isLine) OUT[i] = 0;
      if (flat) {
        E[i] = u;
        N[i] = v - vc;
        D[i] = 1;
        A[i] = 0;
        continue;
      }
      const a = u * c;
      const b = v * c;
      const cb = Math.cos(b);
      const X = cb * Math.sin(a);
      const Y = Math.sin(b);
      const Z = cb * Math.cos(a);
      const n2 = Y * ct - Z * st;
      const d = Y * st + Z * ct;
      E[i] = X;
      N[i] = n2;
      D[i] = d;
      // Only read round the back (see makeDrawer).
      if (d <= 0) A[i] = Math.atan2(-n2, X);
    }
    return out;
  }

  // Whether all of sequence s, spanning sheet longitudes u0..u1, lies round
  // the back of the sphere, where nothing of it is drawn: while the globe is
  // still round that's half the world, which would otherwise be projected
  // every frame for nothing. Exact, not a guess: depth is
  // sin(b)·st + cos(b)·cos(a)·ct for a point at angles a = c·u, b = c·v, so
  // over the sequence's box it's at most sin(b)·st + cos(b)·K, with K the
  // box's largest cos(a) times ct, and that peaks at b = atan2(st, K).
  function behind(u0, u1, s) {
    if (c <= FLAT_C) return false;
    const a0 = c * Math.max(-uMax, Math.min(uMax, u0));
    const a1 = c * Math.max(-uMax, Math.min(uMax, u1));
    const cosMax = a0 <= 0 && a1 >= 0 ? 1 : Math.max(Math.cos(a0), Math.cos(a1));
    const K = cosMax * ct;
    const vOf = (lat) => Math.max(-vMax, Math.min(vMax, (1 - e) * lat + e * mercY(lat)));
    const b0 = c * vOf(SLAT[s]);
    const b1 = c * vOf(NLAT[s]);
    const peak = Math.atan2(st, K);
    const most =
      peak >= b0 && peak <= b1
        ? Math.hypot(st, K)
        : Math.max(Math.sin(b0) * st + Math.cos(b0) * K, Math.sin(b1) * st + Math.cos(b1) * K);
    return most < -1e-9;
  }

  // Whether everything between sheet longitudes u0..u1, reaching at most
  // vFar from the equator, lands off the left or right of the screen (and so
  // needn't be projected). Once the sheet is this flat (c < 1/2) nothing is
  // drawn round the back, and a point's distance across the screen from the
  // center is at least R·cos(c·v)·sin(c·|u|), which also holds where it's
  // pushed out to the rim. Narrow screens on the flat map show a fraction of
  // the world, so most of it is skipped there.
  function offScreen(u0, u1, vFar) {
    if (u0 <= 0 && u1 >= 0) return false;
    const near = u0 > 0 ? u0 : -u1;
    const farU = Math.min(u0 > 0 ? u1 : -u0, uMax);
    const room = (u0 > 0 ? width - px : px) + 2;
    if (c <= FLAT_C) return L * near > room;
    if (c * vFar >= Math.PI / 2) return false;
    const d = R * Math.cos(c * vFar) * Math.min(Math.sin(c * near), Math.sin(c * farU));
    return d > room;
  }

  // Strokes one sequence, leaving out what's past the drawn part of the sheet.
  function strokeSeq(ctx, s, copy) {
    const out = project(s, copy, true);
    if (out < 0) return;
    if (out === 0) {
      draw.line(ctx, cur[s]);
      return;
    }
    let run = [];
    for (const i of cur[s]) {
      if (!OUT[i]) run.push(i);
      else {
        if (run.length > 1) draw.line(ctx, run);
        run = [];
      }
    }
    if (run.length > 1) draw.line(ctx, run);
  }

  function fillPolys(ctx, list, copy) {
    for (const poly of list) {
      // Holes lie inside the outer ring, so they're off the sheet with it.
      if (project(poly[0], copy) < 0) continue;
      for (let j = 1; j < poly.length; j++) project(poly[j], copy, false, poly[0]);
      draw.polygon(
        ctx,
        poly.map((s) => cur[s]),
      );
    }
  }

  return {
    view,
    // How many world copies either side are needed to cover `width` px.
    // The drawn sheet reaches u = ±uMax, and shapes in copy k + 1 reach back
    // as far as u = 2kπ (Antarctica, which spans the whole world), so copies
    // up to k >= uMax / 2π can show; anything past the edge is clipped.
    copies(width) {
      const fit = c > FLAT_C ? Math.ceil(uMax / TAU) : Infinity;
      return Math.max(0, Math.min(3, fit, Math.ceil(width / (TAU * L))));
    },
    fillLand(ctx, copy = 0) {
      fillPolys(ctx, land, copy);
    },
    fillAntarctica(ctx, copy = 0) {
      fillPolys(ctx, antarctica, copy);
    },
    fillCountry(ctx, index, copy = 0) {
      fillPolys(ctx, shapes[index], copy);
    },
    fillDisputed(ctx, copy = 0) {
      fillPolys(ctx, disputed, copy);
    },
    // Calls stroke(width) after building each area's stripes (all copies).
    strokeHatch(ctx, copies, stroke) {
      for (const area of hatch) {
        ctx.beginPath();
        for (let k = -copies; k <= copies; k++) {
          for (const s of area.lines) strokeSeq(ctx, s, k);
        }
        stroke(area.width);
      }
    },
    strokeBorders(ctx, copy = 0) {
      for (const s of borders) strokeSeq(ctx, s, copy);
    },
    fillLakes(ctx, copy = 0) {
      fillPolys(ctx, lakes, copy);
    },
    strokeGraticule(ctx) {
      for (const s of parallels.concat(meridians)) strokeSeq(ctx, s, 0);
    },
    // The sphere's radius on screen.
    radius: () => R,
    // Screen point of [lon, lat] (degrees) in world copy `copy`, or null if
    // it's round the back.
    point(lon, lat, copy = 0) {
      let u = lon * RAD - lon0;
      u -= Math.round(u / TAU) * TAU;
      u += copy * TAU;
      const p = lat * RAD;
      const v = (1 - e) * p + e * mercY(p);
      // A copy of the point off the drawn part of the sheet.
      if (u > uMax || u < -uMax || v > vMax || v < -vMax) return null;
      let x;
      let y;
      if (c <= FLAT_C) {
        x = u;
        y = v - vc;
      } else {
        const a = u * c;
        const b = v * c;
        const cb = Math.cos(b);
        const Z = cb * Math.cos(a);
        const Y = Math.sin(b);
        if (Y * st + Z * ct <= 0) return null;
        x = cb * Math.sin(a);
        y = Y * ct - Z * st;
      }
      return [px + R * x, py - R * y];
    },
  };
}
