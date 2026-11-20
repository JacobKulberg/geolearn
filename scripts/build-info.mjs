// Builds the data behind the info sidebar, keyed by the display names the app
// uses. Source: the world-countries package (facts and flags).
//
//   src/data/info.json   official name, capital, area, official languages,
//                        currencies, neighbours, flag aspect ratio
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
  const svg = minify(readFileSync(require.resolve(`world-countries/data/${code}.svg`), 'utf8'));
  checkNamespaces(svg, code);
  flags[code] = svg;
  info[name] = {
    flag: code,
    ratio: ratioOf(svg, code),
    official: c.name.official,
    capital: c.capital,
    area: c.area,
    languages: LANGUAGES[name] ?? Object.values(c.languages ?? {}),
    currencies,
    // Only neighbours that are on the map, by their display names.
    borders: c.borders.map((b) => nameByCca3.get(b)).filter(Boolean).sort(),
  };
}
for (const n of Object.keys(LANGUAGES)) if (!info[n]) throw new Error(`unknown place: ${n}`);

const missing = names.filter((n) => !info[n]);
writeFileSync(new URL('../src/data/info.json', import.meta.url), JSON.stringify(info));
writeFileSync(new URL('../src/data/flags.json', import.meta.url), JSON.stringify(flags));
const size = Object.values(flags).reduce((n, s) => n + s.length, 0);
console.log(`${Object.keys(info).length} places with info, flags ${Math.round(size / 1024)} KB; none for: ${missing.join(', ')}`);
