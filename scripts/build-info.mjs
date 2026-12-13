// Builds the data behind the info sidebar, keyed by the display names the app
// uses. Source: the world-countries package (facts and flags).
//
//   src/data/info.json   official name, capital, area, official languages,
//                        currencies, neighbors, flag aspect ratio
//   src/data/flags.json  every flag as a minified SVG string, in one file so
//                        the app can fetch them all at once and show any flag
//                        instantly
//
//   npm run info

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fullName } from '../src/names.js';

const require = createRequire(import.meta.url);
const all = require('world-countries');
const topo = JSON.parse(readFileSync(new URL('../src/data/world.json', import.meta.url), 'utf8'));

const names = ['countries', 'disputed', 'territories', 'other'].flatMap((k) =>
  topo.objects[k].geometries.map((g) => fullName(g.properties.name)),
);

// Display names the dataset spells differently. Northern Cyprus, Somaliland,
// Siachen Glacier and the Ashmore and Cartier Islands have no entry.
const CODE = {
  Turkey: 'TR',
  'Cabo Verde': 'CV',
  'U.S. Virgin Islands': 'VI',
  // One shape on the map for two territories; Christmas Island is the larger.
  'Christmas Island and Cocos Islands': 'CX',
};

// Official names the dataset gets wrong; null for none.
const OFFICIAL = {
  // "Republic of Ireland" is a description; the name is just Ireland.
  Ireland: 'Ireland',
  // The dataset's is one side's name in the dispute.
  'Western Sahara': null,
  // The dataset's covers only Christmas Island.
  'Christmas Island and Cocos Islands': null,
};

// The dataset's languages mix official, national, regional and widely spoken
// ones. These are the official languages at the national level where it gets
// them wrong or leaves some out.
const LANGUAGES = {
  Afghanistan: ['Pashto', 'Dari'],
  Algeria: ['Arabic', 'Berber (Tamazight)'],
  Argentina: ['Spanish'],
  Austria: ['German'],
  Azerbaijan: ['Azerbaijani'],
  Belize: ['English'],
  Bolivia: [
    'Spanish', 'Aymara', 'Araona', 'Baure', 'Bésiro', 'Canichana', 'Cavineño', 'Cayubaba',
    'Chácobo', 'Chimán', 'Ese Ejja', 'Guaraní', "Guarasu'we", 'Guarayu', 'Itonama', 'Leco',
    'Machajuyai-Kallawaya', 'Machineri', 'Maropa', 'Mojeño-Ignaciano', 'Mojeño-Trinitario', 'Moré',
    'Mosetén', 'Movima', 'Pacawara', 'Puquina', 'Quechua', 'Sirionó', 'Tacana', 'Tapieté',
    'Toromona', 'Uru-Chipaya', 'Weenhayek', 'Yaminawa', 'Yuki', 'Yuracaré', 'Zamuco',
  ],
  China: ['Chinese (Mandarin)'],
  Congo: ['French'],
  Czechia: ['Czech'],
  'Democratic Republic of the Congo': ['French'],
  Ethiopia: ['Amharic', 'Afar', 'Oromo', 'Somali', 'Tigrinya'],
  'Guinea-Bissau': ['Portuguese'],
  India: ['Hindi', 'English'],
  Iran: ['Persian'],
  Iraq: ['Arabic', 'Kurdish'],
  Israel: ['Hebrew'],
  Jamaica: ['English'],
  Lebanon: ['Arabic'],
  Malaysia: ['Malay'],
  Mali: [
    'Bambara', 'Bobo', 'Bozo', 'Dogon', 'Fula', 'Hassaniya Arabic', 'Kassonke', 'Maninke',
    'Minyanka', 'Senufo', 'Songhay', 'Soninke', 'Tamasheq',
  ],
  Mauritius: ['English', 'French'],
  Moldova: ['Romanian'],
  Namibia: ['English'],
  'North Macedonia': ['Macedonian', 'Albanian'],
  Rwanda: ['Kinyarwanda', 'English', 'French', 'Swahili'],
  'Sint Maarten': ['English', 'Dutch'],
  'South Africa': [
    'Afrikaans', 'English', 'Northern Sotho', 'Southern Ndebele', 'Southern Sotho', 'Swazi',
    'Tsonga', 'Tswana', 'Venda', 'Xhosa', 'Zulu', 'South African Sign Language',
  ],
  Switzerland: ['German', 'French', 'Italian', 'Romansh'],
  Tajikistan: ['Tajik'],
  Turkmenistan: ['Turkmen'],
  Uzbekistan: ['Uzbek'],
  'Western Sahara': ['Arabic', 'Spanish'],
  Zimbabwe: [
    'Chewa', 'Chibarwe', 'English', 'Kalanga', 'Khoisan', 'Nambya', 'Ndau', 'Ndebele', 'Shangani',
    'Shona', 'Sotho', 'Tonga', 'Tswana', 'Venda', 'Xhosa', 'Zimbabwean Sign Language',
  ],
};

const fold = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
function find(name) {
  if (CODE[name]) return all.find((c) => c.cca2 === CODE[name]);
  const hits = all.filter((c) =>
    [c.name.common, c.name.official, ...c.altSpellings].some((s) => fold(s) === fold(name)),
  );
  if (hits.length > 1) throw new Error(`ambiguous: ${name}`);
  return hits[0];
}

// ---------- flags ----------

// Many of the flags were saved from Inkscape and carry its metadata, often
// more than the drawing itself. Strip that and the whitespace between tags.
function minify(svg) {
  return svg
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<metadata[\s\S]*?<\/metadata>/g, '')
    // Whole Inkscape elements (Fiji's <inkscape:perspective>), as well as
    // their attributes: with the namespaces gone, any left would make the
    // SVG invalid and the browser would show no flag at all.
    .replace(/<(?:inkscape|sodipodi):[\w-]+\b[^>]*\/>/g, '')
    .replace(/<((?:inkscape|sodipodi):[\w-]+)\b[\s\S]*?<\/\1>/g, '')
    .replace(/\s(?:inkscape|sodipodi):[\w-]+="[^"]*"/g, '')
    .replace(/\sxmlns:(?:dc|cc|rdf|sodipodi|inkscape)="[^"]*"/g, '')
    // Coat-of-arms paths carry six or more decimals; three is far below a
    // pixel at any size the app draws. Always keep the decimal point: paths
    // write "1.0004.5" for 1.0004 then 0.5, so "1" would turn it into 1.5.
    .replace(/\d*\.\d{4,}/g, (n) => parseFloat(n).toFixed(3))
    .replace(/>\s+</g, '><')
    .replace(/\s+/g, ' ')
    .trim();
}

// Coat-of-arms path data is most of the file (Mexico's flag is 300 KB of it).
// Round its coordinates to a step under 1/4000 of the flag's size, still far
// below a pixel at any size the app draws, and write them with no bytes the
// path syntax doesn't need. Then remove ids nothing refers to (Inkscape names
// every path). Together about 35% off the gzipped flags.
const decimalsFor = (size) => Math.max(0, Math.ceil(Math.log10(4000 / size)));

// 1.50 -> 1.5, 0.5 -> .5, -0.0 -> 0
function formatNum(x, decimals) {
  const s = x.toFixed(decimals).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace(/^(-?)0\./, '$1.');
  return s === '-0' ? '0' : s;
}

// Numbers joined as tightly as the syntax allows: a minus sign separates two
// numbers by itself, and so does a point when the previous number has one.
function joinNums(parts) {
  let out = '';
  let prev = null; // the previous number, or null after a command letter
  for (const p of parts) {
    if (typeof p === 'number' || /^[-.\d]/.test(p)) {
      const s = String(p);
      if (prev !== null && !(s[0] === '-' || (s[0] === '.' && prev.includes('.')))) out += ' ';
      out += s;
      prev = s;
    } else {
      out += p;
      prev = null;
    }
  }
  return out;
}

const PARAMS = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7, z: 0 };

// Rounds path data. Relative commands (lowercase) place each point from the
// last, so rounding each offset on its own would let the errors add up along
// the path (Norfolk Island's pine tree drifts visibly). Instead each offset is
// rounded from where the rounded path actually is to where the true path is,
// so the rounded path never strays more than half a step. Returns null for
// anything it can't parse, to leave that path as it was.
function roundPath(d, decimals) {
  const step = 10 ** -decimals;
  const round = (x) => Math.round(x / step) * step;
  // Tokens: command letters and numbers. Arc flags can be written run
  // together ("a5 5 0 011 1"), so inside an arc they are read one digit each.
  const groups = [];
  let i = 0;
  let cmd = null;
  let group = null;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i])) i++;
  };
  for (skip(); i < d.length; skip()) {
    if (/[a-z]/i.test(d[i]) && d[i] !== 'e' && d[i] !== 'E') {
      cmd = d[i++];
      if (!(cmd.toLowerCase() in PARAMS)) return null;
      group = { cmd, letter: true, nums: [] };
      groups.push(group);
      continue;
    }
    if (!cmd) return null;
    const n = PARAMS[cmd.toLowerCase()];
    if (n === 0) return null;
    if (group.nums.length === n) {
      // An implicit repeat: after M/m, further pairs are lines.
      const next = cmd === 'M' ? 'L' : cmd === 'm' ? 'l' : cmd;
      group = { cmd: next, letter: false, nums: [] };
      groups.push(group);
      cmd = next;
    }
    const k = group.nums.length;
    if (cmd.toLowerCase() === 'a' && (k === 3 || k === 4)) {
      if (!/[01]/.test(d[i])) return null;
      group.nums.push(+d[i++]);
      continue;
    }
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(d.slice(i, i + 40));
    if (!m) return null;
    group.nums.push(parseFloat(m[0]));
    i += m[0].length;
  }
  if (groups.some((g) => g.nums.length !== PARAMS[g.cmd.toLowerCase()])) return null;

  // The true pen position and the rounded one, and where each subpath began.
  let cx = 0, cy = 0, rx = 0, ry = 0;
  let sx = 0, sy = 0, srx = 0, sry = 0;
  const parts = [];
  for (const { cmd: c, letter, nums } of groups) {
    const lower = c.toLowerCase();
    const rel = c === lower;
    if (letter) parts.push(c);
    // A coordinate: from the true target, the value to write, so the rounded
    // pen lands as close to it as the step allows.
    const coord = (v, cur, rcur) => (rel ? round(cur + v - rcur) : round(v));
    const out = [];
    if (lower === 'z') {
      [cx, cy, rx, ry] = [sx, sy, srx, sry];
    } else if (lower === 'h' || lower === 'v') {
      const x = lower === 'h';
      const q = x ? coord(nums[0], cx, rx) : coord(nums[0], cy, ry);
      out.push(q);
      if (x) [cx, rx] = rel ? [cx + nums[0], rx + q] : [nums[0], q];
      else [cy, ry] = rel ? [cy + nums[0], ry + q] : [nums[0], q];
    } else {
      // Arcs: radii, rotation and the two flags, then the end point.
      const first = lower === 'a' ? 5 : 0;
      if (lower === 'a') out.push(round(nums[0]), round(nums[1]), round(nums[2]), nums[3], nums[4]);
      // Control points are relative to the segment's start, like its end.
      for (let j = first; j < nums.length; j += 2) {
        out.push(coord(nums[j], cx, rx), coord(nums[j + 1], cy, ry));
      }
      const [ex, ey] = nums.slice(-2);
      const [qx, qy] = out.slice(-2);
      [cx, cy, rx, ry] = rel ? [cx + ex, cy + ey, rx + qx, ry + qy] : [ex, ey, qx, qy];
      if (lower === 'm' && letter) [sx, sy, srx, sry] = [cx, cy, rx, ry];
    }
    parts.push(...out.map((v) => formatNum(v, decimals)));
  }
  return joinNums(parts);
}

function shrinkPaths(svg) {
  const root = svg.match(/<svg\b[^>]*>/)[0];
  const vb = root.match(/viewBox="([^"]*)"/)?.[1].trim().split(/[\s,]+/).map(Number);
  const size = vb ? Math.max(vb[2], vb[3]) : parseFloat(root.match(/\swidth="([\d.]+)/)?.[1]) || 1000;
  const out = svg.replace(/\s(d|points)="([^"]*)"/g, (whole, attr, v) => {
    // A path drawn small inside a scaled-up group (the USA's stars) has to
    // keep the precision its own coordinates need: go by the larger of the
    // flag and the path.
    const nums = (v.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(parseFloat);
    const extent = Math.max(...nums.map(Math.abs), 1e-9);
    const decimals = Math.max(decimalsFor(size), decimalsFor(extent));
    if (attr === 'points') {
      if (nums.length % 2) return whole;
      const pairs = [];
      for (let j = 0; j + 1 < nums.length; j += 2) {
        pairs.push(`${formatNum(nums[j], decimals)},${formatNum(nums[j + 1], decimals)}`);
      }
      return ` points="${pairs.join(' ')}"`;
    }
    const d = roundPath(v, decimals);
    return d === null ? whole : ` d="${d}"`;
  });
  return out.replace(/\sid="([^"]*)"/g, (m, id) => (out.includes(`#${id}`) ? m : ''));
}

// Every prefix used (sodipodi:x, inkscape:x="...") must still be declared,
// or the SVG doesn't parse and the flag silently fails to show.
function checkNamespaces(svg, code) {
  const declared = new Set([...svg.matchAll(/xmlns:([\w.-]+)=/g)].map((m) => m[1]));
  const used = [...svg.matchAll(/<\/?([A-Za-z_][\w.-]*):|\s([A-Za-z_][\w.-]*):[\w.-]+=/g)].map((m) => m[1] ?? m[2]);
  const missing = [...new Set(used)].filter((p) => p !== 'xmlns' && p !== 'xml' && !declared.has(p));
  if (missing.length) throw new Error(`flag ${code}: undeclared namespace ${missing.join(', ')}`);
}

// Width over height, as the flag is drawn: from the width and height when
// both are given (Qatar stretches its viewBox to them), else the viewBox.
function ratioOf(svg, code) {
  const root = svg.match(/<svg\b[^>]*>/)[0];
  const attr = (n) => root.match(new RegExp(`\\s${n}="([^"]*)"`))?.[1];
  const w = parseFloat(attr('width'));
  const h = parseFloat(attr('height'));
  const vb = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const sized = w > 0 && h > 0 && !/%/.test(attr('width') + attr('height'));
  const ratio = sized ? w / h : vb ? vb[2] / vb[3] : NaN;
  if (!(ratio > 0)) throw new Error(`no size for flag ${code}`);
  const stretch = /preserveAspectRatio="none"/.test(root);
  if (sized && vb && !stretch && Math.abs(vb[2] / vb[3] / ratio - 1) > 0.01) {
    console.warn(`flag ${code}: viewBox and size disagree`);
  }
  return Math.round(ratio * 1000) / 1000;
}

// ---------- build ----------

const found = new Map(names.map((n) => [n, find(n)]));
const nameByCca3 = new Map([...found].filter(([, c]) => c).map(([n, c]) => [c.cca3, n]));

const info = {};
const flags = {};
for (const [name, c] of found) {
  if (!c) continue;
  // Some names come lowercase ("krone").
  const currencies = Object.values(c.currencies ?? {}).map(({ name: n, symbol }) => {
    const cap = n[0].toUpperCase() + n.slice(1);
    return symbol && symbol !== n ? `${cap} (${symbol})` : cap;
  });
  const code = c.cca3.toLowerCase();
  const svg = shrinkPaths(minify(readFileSync(require.resolve(`world-countries/data/${code}.svg`), 'utf8')));
  checkNamespaces(svg, code);
  flags[code] = svg;
  info[name] = {
    flag: code,
    ratio: ratioOf(svg, code),
    ...((name in OFFICIAL ? OFFICIAL[name] : c.name.official) && {
      official: name in OFFICIAL ? OFFICIAL[name] : c.name.official,
    }),
    capital: c.capital,
    area: c.area,
    languages: LANGUAGES[name] ?? Object.values(c.languages ?? {}),
    currencies,
    // Only neighbors that are on the map, by their display names.
    borders: c.borders.map((b) => nameByCca3.get(b)).filter(Boolean).sort(),
  };
}
for (const n of Object.keys(LANGUAGES)) if (!info[n]) throw new Error(`unknown place: ${n}`);

const missing = names.filter((n) => !info[n]);
writeFileSync(new URL('../src/data/info.json', import.meta.url), JSON.stringify(info));
writeFileSync(new URL('../src/data/flags.json', import.meta.url), JSON.stringify(flags));
const size = Object.values(flags).reduce((n, s) => n + s.length, 0);
console.log(`${Object.keys(info).length} places with info, flags ${Math.round(size / 1024)} KB; none for: ${missing.join(', ')}`);
