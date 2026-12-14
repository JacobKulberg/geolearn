// Fast orthographic renderer for the globe.
//
// d3's generic path renderer re-runs spherical polygon clipping (including a
// point-in-polygon test per polygon) on every frame, which was most of the
// frame budget. Here every vertex is converted to a unit 3D vector once; each
// frame is a single rotation pass over a typed array, then rings and lines are
// drawn straight from those buffers. Points behind the globe are pushed out to
// the rim and runs of them are drawn as rim arcs, which gives correct horizon
// clipping for fills.

import { hatchAreas } from './hatch.js';

const RAD = Math.PI / 180;
const TAU = 2 * Math.PI;

// Vertices closer than this (CSS px) to the previously drawn one are skipped.
// Path building dominates frame time, and at globe scale most of the data is
// sub-pixel. This adapts continuously to zoom, so detail never pops.
const MIN_STEP2 = 0.5 * 0.5;

const wrap = (d) => (d > Math.PI ? d - TAU : d < -Math.PI ? d + TAU : d);

export function decodeArcs(topo) {
  const t = topo.transform;
  return topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map((p) => {
      if (t) {
        x += p[0];
        y += p[1];
        return [x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]];
      }
      return p;
    });
  });
}

function graticuleLines(step = 10, res = 5) {
  const lines = [];
  for (let lon = -180; lon < 180; lon += step) {
    const line = [];
    for (let lat = -80; lat <= 80; lat += res) line.push([lon, lat]);
    lines.push(line);
  }
  for (let lat = -80; lat <= 80; lat += step) {
    const line = [];
    for (let lon = -180; lon <= 180; lon += res) line.push([lon, lat]);
    lines.push(line);
  }
  return lines;
}

// Draws rings and lines from per-vertex view-space buffers: E (east) and N
// (north) in units of the radius, D the depth (> 0 in front), A the screen
// angle around the center. Points behind are pushed out to the rim and runs
// of them drawn as rim arcs, which gives correct horizon clipping for fills.
// Shared by the globe and the globe-to-Mercator fold (morph.js).
export function makeDrawer(E, N, D, A) {
  let cx = 0;
  let cy = 0;
  let R = 1;
  let lx = 0;
  let ly = 0;

  function moveTo(ctx, x, y) {
    ctx.moveTo(x, y);
    lx = x;
    ly = y;
  }

  // Always-drawn vertex (crossings, rim points).
  function lineTo(ctx, x, y) {
    ctx.lineTo(x, y);
    lx = x;
    ly = y;
  }

  // Skippable vertex.
  function stepTo(ctx, x, y) {
    const dx = x - lx;
    const dy = y - ly;
    if (dx * dx + dy * dy < MIN_STEP2) return;
    ctx.lineTo(x, y);
    lx = x;
    ly = y;
  }

  // Angle on the rim where the segment p→q crosses the horizon.
  function crossAngle(p, q) {
    const t = D[p] / (D[p] - D[q]);
    return Math.atan2(-(N[p] + t * (N[q] - N[p])), E[p] + t * (E[q] - E[p]));
  }

  // Draws one closed ring as a subpath. Returns its winding number around the
  // globe center, or null if the ring is entirely on the far side. A is only
  // ever filled in for points on the far side (see rotate()): a ring wholly
  // in front returns 0, since its winding never adds a rim circle (see
  // polygon()), and one that crosses the horizon gets the angles of its front
  // points worked out here. So the atan2 is paid only near the horizon.
  // Without `winding` it always returns 0.
  function ring(ctx, idx, winding = true) {
    const m = idx.length;
    let visible = false;
    let behind = false;
    for (let k = 0; k < m; k++) {
      if (D[idx[k]] > 0) visible = true;
      else behind = true;
      if (visible && behind) break;
    }
    if (!visible) return null;
    if (!behind) winding = false;
    else if (winding) {
      for (let k = 0; k < m; k++) {
        const i = idx[k];
        if (D[i] > 0) A[i] = Math.atan2(-N[i], E[i]);
      }
    }

    let total = 0;
    let p = idx[0];
    let front = D[p] > 0;
    let arcFrom = 0;
    let sweep = 0;

    if (front) moveTo(ctx, cx + R * E[p], cy - R * N[p]);
    else {
      moveTo(ctx, cx + R * Math.cos(A[p]), cy + R * Math.sin(A[p]));
      arcFrom = A[p];
    }

    for (let k = 1; k < m; k++) {
      const q = idx[k];
      const qFront = D[q] > 0;
      if (winding) total += wrap(A[q] - A[p]);
      if (front && qFront) {
        stepTo(ctx, cx + R * E[q], cy - R * N[q]);
      } else if (front) {
        const c = crossAngle(p, q);
        lineTo(ctx, cx + R * Math.cos(c), cy + R * Math.sin(c));
        arcFrom = c;
        sweep = wrap(A[q] - c);
        front = false;
      } else if (!qFront) {
        sweep += wrap(A[q] - A[p]);
      } else {
        const c = crossAngle(p, q);
        sweep += wrap(c - A[p]);
        ctx.arc(cx, cy, R, arcFrom, arcFrom + sweep, sweep < 0);
        lineTo(ctx, cx + R * E[q], cy - R * N[q]);
        sweep = 0;
        front = true;
      }
      p = q;
    }
    if (!front) ctx.arc(cx, cy, R, arcFrom, arcFrom + sweep, sweep < 0);
    // No closePath(): fill() closes subpaths implicitly, the ring already ends
    // on its first vertex, and in Chrome closePath() gets slower as the path
    // grows, which made it the single most expensive call in the frame.
    return Math.round(total / TAU);
  }

  // A ring known to lie wholly in front (see detail.js): no horizon to cut
  // it at, so its points are just walked, skipping those too close together.
  function frontRing(ctx, idx) {
    let p = idx[0];
    let x = cx + R * E[p];
    let y = cy - R * N[p];
    ctx.moveTo(x, y);
    let px = x;
    let py = y;
    for (let k = 1, m = idx.length; k < m; k++) {
      p = idx[k];
      x = cx + R * E[p];
      y = cy - R * N[p];
      const dx = x - px;
      const dy = y - py;
      if (dx * dx + dy * dy < MIN_STEP2) continue;
      ctx.lineTo(x, y);
      px = x;
      py = y;
    }
    lx = px;
    ly = py;
  }

  // A polygon whose visible part wraps the rim (it contains the point
  // directly behind the globe) needs a rim circle added so the fill covers the
  // band between its edge and the horizon instead of the middle of the disc.
  // Exterior rings are clockwise, holes counter-clockwise (d3 convention).
  function polygon(ctx, rings) {
    const w0 = ring(ctx, rings[0]);
    if (w0 === null) return;
    let inside = w0 === 1 ? 1 : 0;
    let sum = w0;
    for (let j = 1; j < rings.length; j++) {
      const w = ring(ctx, rings[j]);
      if (w === null) continue;
      sum += w;
      if (w === -1) inside = 0;
    }
    for (let k = inside - sum; k !== 0; k += k > 0 ? -1 : 1) {
      ctx.moveTo(cx + R, cy);
      ctx.arc(cx, cy, R, 0, TAU, k < 0);
    }
  }

  function line(ctx, idx) {
    let p = idx[0];
    let front = D[p] > 0;
    if (front) moveTo(ctx, cx + R * E[p], cy - R * N[p]);
    const last = idx.length - 1;
    for (let k = 1; k <= last; k++) {
      const q = idx[k];
      const qFront = D[q] > 0;
      if (front && qFront) {
        if (k === last) lineTo(ctx, cx + R * E[q], cy - R * N[q]);
        else stepTo(ctx, cx + R * E[q], cy - R * N[q]);
      } else if (front || qFront) {
        const c = crossAngle(p, q);
        const x = cx + R * Math.cos(c);
        const y = cy + R * Math.sin(c);
        if (front) lineTo(ctx, x, y);
        else {
          moveTo(ctx, x, y);
          lineTo(ctx, cx + R * E[q], cy - R * N[q]);
        }
      }
      p = q;
      front = qFront;
    }
  }

  return {
    // The sphere's center and radius on screen.
    view(x, y, radius) {
      cx = x;
      cy = y;
      R = radius;
    },
    ring,
    frontRing,
    polygon,
    line,
  };
}

// Rotates unit vectors X, Y, Z (indices from..to) into view space for a globe
// centered on [lon, lat] (degrees): E east, N north, D depth (> 0 in front).
// A, the screen angle round the center, is only needed for points round the
// back (see makeDrawer), so only they pay for the atan2.
export function rotate(X, Y, Z, E, N, D, A, from, to, centerLon, centerLat) {
  const l = centerLon * RAD;
  const p = centerLat * RAD;
  const sl = Math.sin(l);
  const cl = Math.cos(l);
  const sp = Math.sin(p);
  const cp = Math.cos(p);
  const nx = -sp * cl;
  const ny = -sp * sl;
  const dx = cp * cl;
  const dy = cp * sl;
  for (let i = from; i < to; i++) {
    const x0 = X[i];
    const y0 = Y[i];
    const z0 = Z[i];
    const e = -sl * x0 + cl * y0;
    const nn = nx * x0 + ny * y0 + cp * z0;
    const d = dx * x0 + dy * y0 + sp * z0;
    E[i] = e;
    N[i] = nn;
    D[i] = d;
    if (d <= 0) A[i] = Math.atan2(-nn, e);
  }
}

// Every ring of a GeoJSON Polygon / MultiPolygon (or a Feature or
// FeatureCollection of them), as polygons of [lon, lat] rings.
function polygonsOfGeo(geo) {
  if (geo.type === 'FeatureCollection') return geo.features.flatMap((f) => polygonsOfGeo(f));
  const g = geo.geometry ?? geo;
  if (g.type === 'Polygon') return [g.coordinates];
  if (g.type === 'MultiPolygon') return g.coordinates;
  if (g.type === 'GeometryCollection') return g.geometries.flatMap((x) => polygonsOfGeo(x));
  return [];
}

// A small globe of just the land and a graticule, for decoration (Learn's
// Earth tile). Vertices closer together than `tol` degrees are dropped: it
// is drawn a few hundred pixels across, so the full data would be wasted.
export function createLandGlobe(geo, tol = 0.35) {
  const polys = polygonsOfGeo(geo).map((poly) =>
    poly
      .map((ring) => {
        const out = [ring[0]];
        let [lx, ly] = ring[0];
        for (let i = 1; i < ring.length - 1; i++) {
          const [x, y] = ring[i];
          const dx = (x - lx) * Math.cos(y * RAD);
          const dy = y - ly;
          if (dx * dx + dy * dy < tol * tol) continue;
          out.push(ring[i]);
          lx = x;
          ly = y;
        }
        out.push(ring[ring.length - 1]);
        return out;
      })
      .filter((r) => r.length >= 4),
  ).filter((p) => p.length);
  const lines = graticuleLines(10, 5);
  let n = 0;
  for (const p of polys) for (const r of p) n += r.length;
  for (const l of lines) n += l.length;
  const X = new Float64Array(n);
  const Y = new Float64Array(n);
  const Z = new Float64Array(n);
  let o = 0;
  const indices = (pts) => {
    const idx = new Int32Array(pts.length);
    pts.forEach(([lon, lat], k) => {
      const l = lon * RAD;
      const p = lat * RAD;
      const cp = Math.cos(p);
      X[o] = cp * Math.cos(l);
      Y[o] = cp * Math.sin(l);
      Z[o] = Math.sin(p);
      idx[k] = o++;
    });
    return idx;
  };
  const land = polys.map((p) => p.map(indices));
  const grid = lines.map(indices);
  const E = new Float64Array(n);
  const N = new Float64Array(n);
  const D = new Float64Array(n);
  const A = new Float64Array(n);
  const draw = makeDrawer(E, N, D, A);
  return {
    project(centerLon, centerLat, radius, x, y) {
      draw.view(x, y, radius);
      rotate(X, Y, Z, E, N, D, A, 0, n, centerLon, centerLat);
    },
    fillLand(ctx) {
      for (const p of land) draw.polygon(ctx, p);
    },
    strokeGraticule(ctx) {
      for (const l of grid) draw.line(ctx, l);
    },
  };
}

export function createGlobeRenderer(topo) {
  const topoArcs = decodeArcs(topo);
  const extra = graticuleLines();
  const hatchSets = hatchAreas(topo.objects.disputed.geometries.map((g) => g.properties.bounds));
  const hatchLines = hatchSets.flatMap((a) => a.lines);
  const all = topoArcs.concat(extra, hatchLines);

  let n = 0;
  for (const a of all) n += a.length;

  // Unit vectors, one per vertex.
  const X = new Float64Array(n);
  const Y = new Float64Array(n);
  const Z = new Float64Array(n);
  const start = new Int32Array(all.length);
  const len = new Int32Array(all.length);

  let o = 0;
  all.forEach((arc, i) => {
    start[i] = o;
    len[i] = arc.length;
    for (const [lon, lat] of arc) {
      const l = lon * RAD;
      const p = lat * RAD;
      const cp = Math.cos(p);
      X[o] = cp * Math.cos(l);
      Y[o] = cp * Math.sin(l);
      Z[o] = Math.sin(p);
      o++;
    }
  });

  // Per-frame buffers: view-space east/north coordinates, depth, and the
  // screen-space angle around the globe center.
  const E = new Float64Array(n);
  const N = new Float64Array(n);
  const D = new Float64Array(n);
  const A = new Float64Array(n);

  // Turn a ring or line made of topojson arc references into a flat list of
  // vertex indices. Negative references are reversed arcs; shared endpoints
  // between consecutive arcs are emitted once.
  function sequence(refs) {
    const out = [];
    refs.forEach((ref, j) => {
      const rev = ref < 0;
      const i = rev ? ~ref : ref;
      const s = start[i];
      const l = len[i];
      for (let m = j === 0 ? 0 : 1; m < l; m++) out.push(rev ? s + l - 1 - m : s + m);
    });
    return Int32Array.from(out);
  }

  const polygonsOf = (geom) => {
    if (geom.type === 'Polygon') return [geom.arcs.map(sequence)];
    if (geom.type === 'MultiPolygon') return geom.arcs.map((poly) => poly.map(sequence));
    return [];
  };

  // Hoverable shapes: countries, then disputed areas, then territories, then
  // other places (Antarctica), matching the indices map.js assigns.
  const disputedGeoms = topo.objects.disputed.geometries;
  const geoms = topo.objects.countries.geometries.concat(
    disputedGeoms,
    topo.objects.territories.geometries,
    topo.objects.other.geometries,
  );
  // Merged land and the shared-border mesh are precomputed by build-data.
  const land = polygonsOf(topo.objects.land);
  const borders = topo.objects.borders.arcs.map(sequence);
  // Lakes are filled as water over the land.
  const lakes = polygonsOf(topo.objects.lakes);
  const countries = geoms.map(polygonsOf);
  const disputed = disputedGeoms.flatMap(polygonsOf);
  const rawLine = (i) => Int32Array.from({ length: len[i] }, (_, m) => start[i] + m);
  const graticule = extra.map((_, k) => rawLine(topoArcs.length + k));
  // Per disputed area: its stripe width (degrees) and stripe vertex indices.
  let nextHatch = topoArcs.length + extra.length;
  const hatch = hatchSets.map(({ width, lines }) => ({
    width,
    lines: lines.map(() => rawLine(nextHatch++)),
  }));

  const draw = makeDrawer(E, N, D, A);
  const { polygon, line } = draw;

  // Vertices from here on are the graticule and hatching, not shapes.
  const extrasFrom = start[topoArcs.length] ?? n;

  // `shapes: false` skips projecting the countries, land and borders, for
  // when detail tiles are drawn instead.
  function project(centerLon, centerLat, radius, x, y, shapes = true) {
    draw.view(x, y, radius);
    rotate(X, Y, Z, E, N, D, A, shapes ? 0 : extrasFrom, n, centerLon, centerLat);
  }


  return {
    project,
    fillLand(ctx) {
      for (const poly of land) polygon(ctx, poly);
    },
    fillCountry(ctx, index) {
      for (const poly of countries[index]) polygon(ctx, poly);
    },
    fillDisputed(ctx) {
      for (const poly of disputed) polygon(ctx, poly);
    },
    fillLakes(ctx) {
      for (const poly of lakes) polygon(ctx, poly);
    },
    // Calls stroke(width) after building each area's stripes, so every area
    // gets its own stripe width.
    strokeHatch(ctx, stroke) {
      for (const area of hatch) {
        ctx.beginPath();
        for (const l of area.lines) line(ctx, l);
        stroke(area.width);
      }
    },
    strokeBorders(ctx) {
      for (const l of borders) line(ctx, l);
    },
    strokeGraticule(ctx) {
      for (const l of graticule) line(ctx, l);
    },
  };
}
