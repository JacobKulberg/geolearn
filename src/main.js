import { createMap } from './map.js';
import { settings, PRESETS } from './settings.js';
import { isHex } from './color.js';
import { CONTINENTS, placeOf, regionsOf } from './regions.js';
// The map data ships as its own file (not inside the JS bundle) so it stays
// cached across app releases; the build preloads it from index.html.
import dataUrl from './data/world.json?url';

const topoReady = fetch(dataUrl).then((r) => {
  if (!r.ok) throw new Error(`map data: HTTP ${r.status}`);
  return r.json();
});

const $ = (sel) => document.querySelector(sel);

const canvas = $('#map');
const hoverLabel = $('#hover-label');
const selectedEl = $('#selected');
const toggleButtons = document.querySelectorAll('.toggle button');
const settingsBtn = $('#settings-btn');
const panel = $('#settings');
const scrim = $('#scrim');
const swatches = $('#swatches');
const customInput = $('#custom-color');
const customHex = $('#custom-hex');
const countriesBtn = $('#countries-btn');
const countriesPanel = $('#countries');
const countryCount = $('#country-count');
const searchInput = $('#country-search');
const continentChips = $('#continent-chips');
const regionChips = $('#region-chips');
const countryList = $('#country-list');
const countryEmpty = $('#country-empty');
const phone = matchMedia('(max-width: 560px)');
let selectedName = null; // mirrored from the map, for the list highlight

const startAccent = isHex(settings.get('accent')) ? settings.get('accent') : PRESETS[0].hex;

const map = createMap(canvas, {
  topo: await topoReady,
  mode: settings.get('mode') === 'flat' ? 'flat' : 'globe',
  accent: startAccent,
  onHover(name, x, y, of) {
    if (!name) {
      hoverLabel.hidden = true;
      return;
    }
    // Territories also name the country they belong to: "Greenland · Denmark".
    hoverLabel.replaceChildren(name, ...(of ? [Object.assign(document.createElement('span'), { textContent: ` · ${of}` })] : []));
    hoverLabel.hidden = false;
    // Keep the label on screen near the right/bottom edges.
    const r = hoverLabel.getBoundingClientRect();
    const left = x + 14 + r.width > innerWidth ? x - 14 - r.width : x + 14;
    const top = y + 18 + r.height > innerHeight ? y - 10 - r.height : y + 18;
    hoverLabel.style.transform = `translate(${left}px, ${top}px)`;
  },
  onSelect(name, disputed, of) {
    // Above the name: "Disputed", or for a territory the country it belongs to.
    const tag = disputed ? 'Disputed' : of;
    selectedEl.replaceChildren(...(tag ? [Object.assign(document.createElement('small'), { textContent: tag })] : []), name ?? '');
    markSelected(name);
  },
});

// ---------- accent ----------

function applyAccent(hex) {
  document.documentElement.style.setProperty('--accent', hex);
  map.setAccent(hex);
  customInput.value = hex;
  customHex.textContent = hex.toLowerCase();
  for (const el of swatches.children) {
    el.setAttribute('aria-pressed', String(el.dataset.hex.toLowerCase() === hex.toLowerCase()));
  }
}

for (const { name, hex } of PRESETS) {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.dataset.hex = hex;
  b.style.setProperty('--c', hex);
  b.title = name;
  b.setAttribute('aria-label', name);
  b.addEventListener('click', () => settings.set('accent', hex));
  swatches.append(b);
}

customInput.addEventListener('input', () => settings.set('accent', customInput.value));
$('#reset-btn').addEventListener('click', () => settings.reset());

// ---------- projection ----------

function applyMode(mode, animate) {
  for (const b of toggleButtons) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  map.setMode(mode, { animate });
}

for (const b of toggleButtons) {
  b.addEventListener('click', () => settings.set('mode', b.dataset.mode));
}

settings.subscribe((key, value) => {
  if (key === 'accent') applyAccent(value);
  if (key === 'mode') applyMode(value, true);
});

applyAccent(startAccent);
applyMode(settings.get('mode') === 'flat' ? 'flat' : 'globe', false);

// ---------- panels ----------

const panels = [
  [panel, settingsBtn],
  [countriesPanel, countriesBtn],
];

// Only one panel is open at a time; null closes them all.
function openPanel(target) {
  for (const [p, btn] of panels) {
    p.hidden = p !== target;
    btn.setAttribute('aria-expanded', String(p === target));
  }
  scrim.hidden = !target;
  if (target === countriesPanel && !phone.matches) searchInput.focus();
}
const openNow = () => panels.find(([p]) => !p.hidden)?.[0] ?? null;

for (const [p, btn] of panels) btn.addEventListener('click', () => openPanel(p.hidden ? p : null));
scrim.addEventListener('click', () => openPanel(null));
canvas.addEventListener('pointerdown', () => openPanel(null));

// ---------- countries list ----------

const fold = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const entries = map
  .list()
  .map(({ name, disputed, of, other }) => ({
    name,
    disputed,
    of,
    other,
    // Territories also match their country's name: "denmark" finds Greenland.
    key: fold(of ? `${name} ${of}` : name),
    ...placeOf(name),
  }))
  .sort((a, b) => a.name.localeCompare(b.name));
const countriesOnly = entries.filter((c) => !c.disputed && !c.of && !c.other);
const disputedOnly = entries.filter((c) => c.disputed);
// Territories and other places (Antarctica): only ever shown by a search.
const territoriesOnly = entries.filter((c) => c.of || c.other);

// Disputed areas get their own chip in every row: on the top row it lists all
// of them, on a continent's region row it lists the ones in that continent.
const filter = { continent: null, region: null, disputed: false, query: '' };

function chip(label, count, pressed, onClick, extra = '') {
  const b = document.createElement('button');
  b.className = `chip ${extra}`.trim();
  b.setAttribute('aria-pressed', String(pressed));
  b.append(label, Object.assign(document.createElement('span'), { textContent: count }));
  b.addEventListener('click', onClick);
  return b;
}

const countIn = (list, key, value) => list.filter((c) => c[key] === value).length;

function renderChips() {
  const { continent, region, disputed } = filter;
  continentChips.replaceChildren(
    chip('All', countriesOnly.length, !continent && !disputed, () => setFilter(null, null, false)),
    ...CONTINENTS.map((k) =>
      chip(k, countIn(countriesOnly, 'continent', k), continent === k, () => setFilter(k, null, false)),
    ),
    chip('Disputed', disputedOnly.length, !continent && disputed, () => setFilter(null, null, true), 'disputed'),
  );

  const regions = continent ? regionsOf(continent) : [];
  const disputedHere = continent ? countIn(disputedOnly, 'continent', continent) : 0;
  // A continent with a single region and nothing disputed (South America) has
  // nothing to narrow.
  const showRow = regions.length > 1 || disputedHere > 0;
  regionChips.hidden = !showRow;
  regionChips.replaceChildren(
    ...(!showRow
      ? []
      : [
          chip('All', countIn(countriesOnly, 'continent', continent), !region && !disputed, () =>
            setFilter(continent, null, false),
          ),
          ...(regions.length > 1
            ? regions.map((r) =>
                chip(r, countIn(countriesOnly, 'region', r), region === r, () => setFilter(continent, r, false)),
              )
            : []),
          ...(disputedHere
            ? [chip('Disputed', disputedHere, disputed, () => setFilter(continent, null, true), 'disputed')]
            : []),
        ]),
  );
}

const matchesPlace = (c) =>
  (!filter.continent || c.continent === filter.continent) && (!filter.region || c.region === filter.region);

function visible() {
  const q = fold(filter.query.trim());
  const pool = filter.disputed ? disputedOnly : countriesOnly;
  const shown = pool.filter((c) => matchesPlace(c) && (!q || c.key.includes(q)));
  // A search in the countries view also turns up matching disputed areas and
  // territories, so typing "Palestine" or "Greenland" never comes back empty.
  // They stay out of the unfiltered list and its counts.
  if (q && !filter.disputed) {
    const extra = [...disputedOnly, ...territoriesOnly].filter((c) => matchesPlace(c) && c.key.includes(q));
    return [...shown, ...extra].sort((a, b) => a.name.localeCompare(b.name));
  }
  return shown;
}

function renderList() {
  const shown = visible();
  const pool = filter.disputed ? disputedOnly : countriesOnly;
  const counted = shown.filter((c) => pool.includes(c)).length;
  const noun = filter.disputed ? 'disputed' : 'countries';
  countryCount.textContent =
    counted === pool.length ? `${pool.length} ${noun}` : `${counted} of ${pool.length} ${noun}`;
  countryEmpty.hidden = shown.length > 0;
  countryList.replaceChildren(
    ...shown.map((c) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.dataset.name = c.name;
      if (c.disputed) b.classList.add('disputed');
      b.setAttribute('aria-current', String(c.name === selectedName));
      // Flag disputed areas mixed into the countries view and name a
      // territory's country; otherwise show the region, unless a region is
      // already the filter.
      const tag = c.of ?? (c.disputed && !filter.disputed ? 'disputed' : filter.region ? '' : c.region);
      b.append(c.name, Object.assign(document.createElement('span'), { textContent: tag }));
      li.append(b);
      return li;
    }),
  );
}

function setFilter(continent, region, disputed) {
  Object.assign(filter, { continent, region, disputed });
  renderChips();
  renderList();
  countryList.scrollTop = 0;
}

function pick(name) {
  map.selectByName(name);
  // On phones the sheet covers the map, so get out of the way.
  if (phone.matches) openPanel(null);
}

countryList.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-name]');
  if (b) pick(b.dataset.name);
});
searchInput.addEventListener('input', () => {
  filter.query = searchInput.value;
  renderList();
  countryList.scrollTop = 0;
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const first = visible()[0];
  if (first) pick(first.name);
});

function markSelected(name) {
  selectedName = name;
  for (const b of countryList.querySelectorAll('button[data-name]')) {
    b.setAttribute('aria-current', String(b.dataset.name === name));
  }
}

renderChips();
renderList();

// ---------- offline cache ----------

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Registered after the map is up, so it never competes with first paint.
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (openNow()) openPanel(null);
  else map.clearSelection();
});
