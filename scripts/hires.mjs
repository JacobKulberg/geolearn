// Street-level shapes for small places, from Overture Maps (OpenStreetMap
// data, ODbL): land from OSM's coastline (base/land) cut up between countries
// by their territorial boundaries (divisions/division_area). Natural Earth
// can't show these: it draws Vatican City in 7 points and Tuvalu's atolls as
// 9 blobs.
//
// Overture's own country polygons follow land borders exactly but generalize
// coastlines, and its land follows the coast exactly but knows no countries,
// so each country here is land ∩ its territory. Smaller places are cut out
// first and every later one has the earlier ones taken away, so neighbours
// share exactly the same edge (and the topology turns it into a border). Land
// left over where two countries' boundaries don't quite meet goes to the
// nearest one.
//
// Queries the public Overture bucket with DuckDB, reading only the row groups
// that overlap each area, and caches the result in .cache/.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const STAC = 'https://stac.overturemaps.org/catalog.json';

// The latest release, e.g. "2026-11-18.0".
async function latestRelease() {
  const r = await fetch(STAC);
  if (!r.ok) throw new Error(`Overture catalog: HTTP ${r.status}`);
  const releases = (await r.json()).links.filter((l) => l.rel === 'child').map((l) => l.title.split(' ')[0]);
  return releases.sort().at(-1);
}

// For each [x0, y0, x1, y1] area (degrees, within ±180), returns
// [{ code, geometry }]: the land of each country or dependency (ISO 3166-1
// alpha-2 `code`) inside it, as GeoJSON. Cached per release and area list.
export async function loadHires(areas, cacheDir, release = process.env.OVERTURE_RELEASE) {
  release ??= await latestRelease();
  const key = createHash('sha256').update(JSON.stringify([release, areas])).digest('hex').slice(0, 12);
  const cache = new URL(`hires-${key}.json`, cacheDir);
  if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'));

  const { DuckDBInstance } = await import('@duckdb/node-api');
  const db = await DuckDBInstance.create(':memory:');
  const c = await db.connect();
  await c.run("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial; SET s3_region = 'us-west-2';");
  const s3 = (theme, type) =>
    `read_parquet('s3://overturemaps-us-west-2/release/${release}/theme=${theme}/type=${type}/*', hive_partitioning = 1)`;
  const rows = async (sql) => (await c.runAndReadAll(sql)).getRowObjects();

  const out = [];
  for (const [i, [x0, y0, x1, y1]] of areas.entries()) {
    const t0 = Date.now();
    const env = `ST_MakeEnvelope(${x0}, ${y0}, ${x1}, ${y1})`;
    const overlaps = `bbox.xmin < ${x1} AND bbox.xmax > ${x0} AND bbox.ymin < ${y1} AND bbox.ymax > ${y0}`;
    // Literal bounds in each query, so DuckDB skips the rest of the bucket.
    await c.run(`
      CREATE OR REPLACE TABLE land AS
      SELECT ST_MakeValid(ST_Union_Agg(ST_Intersection(geometry, ${env}))) AS g
      FROM ${s3('base', 'land')}
      WHERE ${overlaps} AND subtype = 'land' AND class = 'land';
      CREATE OR REPLACE TABLE terr AS
      SELECT country, subtype, ST_MakeValid(ST_Intersection(geometry, ${env})) AS g
      FROM ${s3('divisions', 'division_area')}
      WHERE ${overlaps} AND subtype IN ('country', 'dependency') AND is_territorial;
      DELETE FROM terr WHERE ST_IsEmpty(g);
    `);
    const [{ empty }] = await rows('SELECT g IS NULL OR ST_IsEmpty(g) AS empty FROM land');
    if (empty) {
      console.log(`hires area ${i + 1}/${areas.length}: no land`);
      continue;
    }
    // Dependencies before the countries that may also claim them, then
    // smallest first.
    const order = await rows(
      `SELECT rowid AS id, country FROM terr ORDER BY subtype = 'dependency' DESC, ST_Area(g)`,
    );
    await c.run(`
      CREATE OR REPLACE TABLE shapes (country VARCHAR, g GEOMETRY);
      CREATE OR REPLACE TABLE taken AS SELECT ST_GeomFromText('POLYGON EMPTY') AS g;
    `);
    for (const { id } of order) {
      await c.run(`
        INSERT INTO shapes
        SELECT t.country, ST_Difference(ST_Intersection(land.g, t.g), taken.g)
        FROM terr t, land, taken WHERE t.rowid = ${id};
        UPDATE taken SET g = ST_Union(g, (SELECT s.g FROM shapes s ORDER BY rowid DESC LIMIT 1));
      `);
    }
    // Leftover slivers, piece by piece, to the nearest territory.
    await c.run(`
      CREATE OR REPLACE TABLE rest AS
      SELECT UNNEST(ST_Dump(ST_Difference(land.g, taken.g)), recursive := true) FROM land, taken;
      INSERT INTO shapes
      SELECT (SELECT country FROM terr ORDER BY ST_Distance(terr.g, rest.geom) LIMIT 1), rest.geom FROM rest
      WHERE ST_Dimension(rest.geom) = 2;
    `);
    const found = await rows(`
      SELECT country, ST_AsGeoJSON(ST_CollectionExtract(ST_MakeValid(ST_Union_Agg(g)), 3)) AS geojson
      FROM shapes WHERE NOT ST_IsEmpty(g) GROUP BY country
    `);
    for (const { country, geojson } of found) {
      const geometry = JSON.parse(geojson);
      if (geometry.coordinates?.length) out.push({ code: country, geometry });
    }
    console.log(`hires area ${i + 1}/${areas.length}: ${found.map((f) => f.country).join(' ')} (${Date.now() - t0} ms)`);
  }
  writeFileSync(cache, JSON.stringify(out));
  return out;
}

// Polygon set operations on GeoJSON geometries, through DuckDB's spatial
// extension (GEOS): `difference(a, ...bs)` is a minus every b, and `union`
// joins any number. Returns null for an empty result. Call close() when done.
export async function geometryOps() {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const db = await DuckDBInstance.create(':memory:');
  const c = await db.connect();
  await c.run('INSTALL spatial; LOAD spatial;');
  const q = (g) => `ST_GeomFromGeoJSON('${JSON.stringify(g).replaceAll("'", "''")}')`;
  async function run(expr) {
    const [{ g }] = (
      await c.runAndReadAll(`SELECT ST_AsGeoJSON(ST_CollectionExtract(ST_MakeValid(${expr}), 3)) AS g`)
    ).getRowObjects();
    const geom = g && JSON.parse(g);
    return geom?.coordinates?.length ? geom : null;
  }
  return {
    union: (...gs) => run(gs.map(q).reduce((a, b) => `ST_Union(${a}, ${b})`)),
    difference: (a, ...bs) => (bs.length ? run(`ST_Difference(${q(a)}, ${bs.map(q).reduce((x, y) => `ST_Union(${x}, ${y})`)})`) : a),
    close: () => c.closeSync?.(),
  };
}
