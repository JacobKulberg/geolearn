// Natural Earth draws Western Sahara along the line of control: the part
// Morocco administers is inside Morocco and "W. Sahara" is only the eastern
// strip. The whole territory is disputed, so Morocco is cut at the territory's
// northern border (27°40′N) and the southern part given to Western Sahara.
// Shared by build-data (the overview map) and build-detail (zoomed-in tiles),
// so both cut it in exactly the same place.

export const WS_NORTH = 27 + 40 / 60;

// Morocco's geometry split into [north, south] at WS_NORTH.
export function splitMorocco(geom) {
  return [clipPolygons(geom, (p) => p[1] >= WS_NORTH), clipPolygons(geom, (p) => p[1] < WS_NORTH)];
}

// Clips every ring of a (Multi)Polygon to the half-plane where `inside` holds
// (Sutherland–Hodgman against a parallel). Both halves compute the same
// crossing points, so the new edge becomes one shared arc in the topology.
function clipPolygons(geom, inside) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  const cross = (a, b) => {
    const t = (WS_NORTH - a[1]) / (b[1] - a[1]);
    return [a[0] + t * (b[0] - a[0]), WS_NORTH];
  };
  const out = [];
  for (const poly of polys) {
    const rings = [];
    for (const ring of poly) {
      const r = [];
      for (let i = 0; i < ring.length - 1; i++) {
        const a = ring[i];
        const b = ring[i + 1];
        if (inside(a)) {
          r.push(a);
          if (!inside(b)) r.push(cross(a, b));
        } else if (inside(b)) {
          r.push(cross(a, b));
        }
      }
      if (r.length >= 3) rings.push([...r, r[0]]);
    }
    // Drop polygons whose outer ring fell entirely on the other side.
    if (rings.length && poly[0].some(inside)) out.push(rings);
  }
  return { type: 'MultiPolygon', coordinates: out };
}
