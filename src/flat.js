// Fast Mercator path builder for the flat map.
//
// d3's geoPath runs spherical clipping and adaptive resampling on every
// shape, which made building the flat map the slowest part of startup. The
// data is already densified to 1° steps (see build-data), so here every
// vertex is projected once with plain Mercator math and paths are built
// straight from the arcs.
//
// Shapes crossing the antimeridian (Russia, Fiji) are not cut: longitudes are
// unwrapped so each ring stays continuous and may extend a little past ±180°.
// The flat map repeats horizontally, so the overflow lands exactly where the
// neighbouring copy of the world would draw it.

const RAD = Math.PI / 180;
const MAX_LAT = 89;

export function createFlatPaths(topo, unit) {
  const t = topo.transform;
  // Raw lon and projected y per arc vertex; x is computed while building
  // paths, after unwrapping.
  const lon = [];
  const y = [];
  for (const arc of topo.arcs) {
    const L = new Float64Array(arc.length);
    const Y = new Float64Array(arc.length);
    let qx = 0;
    let qy = 0;
    for (let i = 0; i < arc.length; i++) {
      let px = arc[i][0];
      let py = arc[i][1];
      if (t) {
        qx += px;
        qy += py;
        px = qx * t.scale[0] + t.translate[0];
        py = qy * t.scale[1] + t.translate[1];
      }
      const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, py)) * RAD;
      L[i] = px;
      Y[i] = -Math.log(Math.tan(Math.PI / 4 + lat / 2)) * unit;
    }
    lon.push(L);
    y.push(Y);
  }

  const k = RAD * unit;

  // Appends a ring or line (a list of arc references) as one subpath.
  function sequence(path, refs) {
    let prev = NaN;
    refs.forEach((ref, j) => {
      const rev = ref < 0;
      const a = rev ? ~ref : ref;
      const L = lon[a];
      const Y = y[a];
      const n = L.length;
      for (let m = j === 0 ? 0 : 1; m < n; m++) {
        const i = rev ? n - 1 - m : m;
        let x = L[i];
        if (prev === prev) {
          while (x - prev > 180) x -= 360;
          while (x - prev < -180) x += 360;
          path.lineTo(x * k, Y[i]);
        } else {
          path.moveTo(x * k, Y[i]);
        }
        prev = x;
      }
    });
  }

  function polygons(geom) {
    const path = new Path2D();
    const polys = geom.type === 'Polygon' ? [geom.arcs] : geom.type === 'MultiPolygon' ? geom.arcs : [];
    for (const poly of polys) for (const ring of poly) sequence(path, ring);
    return path;
  }

  function lines(geom) {
    const path = new Path2D();
    const ls = geom.type === 'LineString' ? [geom.arcs] : geom.type === 'MultiLineString' ? geom.arcs : [];
    for (const l of ls) sequence(path, l);
    return path;
  }

  // Polylines given directly in [lon, lat] (hatch stripes).
  function rawLines(list) {
    const path = new Path2D();
    const yOf = (lat) => -Math.log(Math.tan(Math.PI / 4 + (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * RAD) / 2)) * unit;
    for (const l of list) {
      l.forEach(([lon, lat], i) => (i ? path.lineTo(lon * k, yOf(lat)) : path.moveTo(lon * k, yOf(lat))));
    }
    return path;
  }

  return { polygons, lines, rawLines };
}
