import { createMap } from './map.js';
import { settings, PRESETS } from './settings.js';
import { isHex } from './color.js';
import { CONTINENTS, placeOf, regionsOf } from './regions.js';
import { createLearn } from './learn.js';
import { swapSide } from './motion.js';
import { feature } from 'topojson-client';
// The map data ships as its own file (not inside the JS bundle) so it stays
// cached across app releases; the build preloads it from index.html.
import dataUrl from './data/world.json?url';
import INFO from './data/info.json';
import { sayFor, play } from './say.js';
// Every flag in one file, so a flag shows the moment a place is picked.
import flagsUrl from './data/flags.json?url';
// State/province lines and capitals, drawn when a place is selected.
import adminUrl from './data/admin.json?url';

// The loading screen in index.html streams the data files (to show their
// progress, and to save them for offline use) before this module has even
// downloaded. In dev it doesn't, or if it failed: then fetch them here.
const loader = window.geolearnLoader;
const fetchJson = (url, what) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`${what}: HTTP ${r.status}`);
    return r.json();
  });
const loaded = (name, url) => (loader?.[name] ?? Promise.reject()).catch(() => fetchJson(url, name));
const topoReady = loaded('world', dataUrl);
topoReady.catch(() => loader?.fail());

const $ = (sel) => document.querySelector(sel);

const canvas = $('#map');
const hoverLabel = $('#hover-label');
const info = $('#info');
const infoKind = $('#info-kind');
const infoFlagBox = $('#info-flag-box');
const infoFlag = $('#info-flag');
const infoName = $('#info-name');
const infoOfficial = $('#info-official');
const infoSay = $('#info-say');
const infoSayText = $('#info-say-text');
const infoSayBtn = $('#info-say-btn');
const infoFacts = $('#info-facts');
const toggleButtons = document.querySelectorAll('.toggle button, .proj button');
const projSwitch = $('.proj');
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
let learn = null; // learn mode, set up once the country list is ready

const savedMode = () => (settings.get('mode') === 'flat' ? 'flat' : 'globe');
// Two views of one page: Learn at /learn/ (the point of the app, also shown
// at / without redirecting) and Explore at /explore/, the map to wander round.
// index.html sets the class before first paint.
const viewFromUrl = () => (location.pathname.endsWith('/explore/') ? 'explore' : 'learn');
let view = viewFromUrl();
const learnUrl = `${import.meta.env.BASE_URL}learn/`;
const exploreUrl = `${import.meta.env.BASE_URL}explore/`;

const startAccent = isHex(settings.get('accent')) ? settings.get('accent') : PRESETS[0].hex;

// Flags as object URLs, made the first time each is needed.
let flagSvgs = null;
const flagsReady = loaded('flags', flagsUrl).then((data) => void (flagSvgs = data));
flagsReady.catch(() => {}); // places still show, just without flags
const flagUrls = new Map();
function flagUrl(code) {
  if (!flagSvgs?.[code]) return null;
  if (!flagUrls.has(code)) {
    const url = URL.createObjectURL(new Blob([flagSvgs[code]], { type: 'image/svg+xml' }));
    flagUrls.set(code, url);
    // Decode ahead of time, so swapping the sidebar's image is instant.
    Object.assign(new Image(), { src: url }).decode().catch(() => {});
  }
  return flagUrls.get(code);
}
// Hovering a place gets its flag ready before the click.
const warmFlag = (name) => name && INFO[name] && flagUrl(INFO[name].flag);

const topo = await topoReady;
const map = createMap(canvas, {
  topo,
  mode: savedMode(),
  accent: startAccent,
  intro: false,
  onHover(name, x, y, of) {
    warmFlag(name);
    // In learn mode the label would give the answer away.
    if (!name || learn?.active()) {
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
  onSelect(name) {
    // In Learn the card or the decks take the sidebar's place.
    if (name && view === 'learn') return;
    markSelected(name);
    showInfo(name);
  },
});

// Without it, selections just skip the provinces and capital.
const adminReady = loaded('admin', adminUrl)
  .then((data) => map.setAdmin(data))
  .catch(() => {});

// The loading screen stays up until the map's first frame is drawn and every
// data file is in (and saved for offline use), so the app is complete when it
// shows.
const afterFirstFrame = new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const allLoaded = Promise.allSettled([afterFirstFrame, adminReady, flagsReady]).then(() => loader?.done());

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
  // The top bar's switch slides its pill across.
  projSwitch.style.setProperty('--i', mode === 'flat' ? 1 : 0);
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
applyMode(savedMode(), false);

// ---------- panels ----------

const panels = [
  [panel, settingsBtn],
  [countriesPanel, countriesBtn],
];

// Only one panel is open at a time; null closes them all.
function openPanel(target) {
  for (const [p, btn] of panels) {
    p.hidden = p !== target;
    btn?.setAttribute('aria-expanded', String(p === target));
  }
  scrim.hidden = !target;
  if (target === countriesPanel && !phone.matches) searchInput.focus();
}
const openNow = () => panels.find(([p]) => !p.hidden)?.[0] ?? null;

for (const [p, btn] of panels) btn?.addEventListener('click', () => openPanel(p.hidden ? p : null));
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
const byName = new Map(entries.map((c) => [c.name, c]));
const countriesOnly = entries.filter((c) => !c.disputed && !c.of && !c.other);
const disputedOnly = entries.filter((c) => c.disputed && !c.of);
const territoriesOnly = entries.filter((c) => c.of);
// Other places (Antarctica): only ever shown by a search.
const othersOnly = entries.filter((c) => c.other && !c.of && !c.disputed);

// What the list shows: countries, disputed areas or territories. The last two
// get their own chip in every row: on the top row it lists all of them, on a
// continent's region row the ones in that continent.
const KINDS = {
  countries: { list: countriesOnly, noun: 'countries' },
  disputed: { list: disputedOnly, noun: 'disputed', chip: 'Disputed' },
  territories: { list: territoriesOnly, noun: 'territories', chip: 'Territories' },
};
const filter = { continent: null, region: null, kind: 'countries', query: '' };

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
  const { continent, region, kind } = filter;
  // The chips for disputed areas and territories, in a continent (or all).
  const kindChips = (where) =>
    ['disputed', 'territories'].flatMap((k) => {
      const n = where ? countIn(KINDS[k].list, 'continent', where) : KINDS[k].list.length;
      return n ? [chip(KINDS[k].chip, n, kind === k && continent === where, () => setFilter(where, null, k), k)] : [];
    });
  continentChips.replaceChildren(
    chip('All', countriesOnly.length, !continent && kind === 'countries', () => setFilter(null, null, 'countries')),
    ...CONTINENTS.map((k) =>
      chip(k, countIn(countriesOnly, 'continent', k), continent === k, () => setFilter(k, null, 'countries')),
    ),
    ...kindChips(null),
  );

  const regions = continent ? regionsOf(continent) : [];
  const kindsHere = continent ? kindChips(continent) : [];
  // A continent with a single region and nothing disputed or held by another
  // country has nothing to narrow.
  const showRow = regions.length > 1 || kindsHere.length > 0;
  regionChips.hidden = !showRow;
  regionChips.replaceChildren(
    ...(!showRow
      ? []
      : [
          chip('All', countIn(countriesOnly, 'continent', continent), !region && kind === 'countries', () =>
            setFilter(continent, null, 'countries'),
          ),
          ...(regions.length > 1
            ? regions.map((r) =>
                chip(r, countIn(countriesOnly, 'region', r), region === r, () => setFilter(continent, r, 'countries')),
              )
            : []),
          ...kindsHere,
        ]),
  );
}

const matchesPlace = (c) =>
  (!filter.continent || c.continent === filter.continent) && (!filter.region || c.region === filter.region);

function visible() {
  const q = fold(filter.query.trim());
  const pool = KINDS[filter.kind].list;
  const shown = pool.filter((c) => matchesPlace(c) && (!q || c.key.includes(q)));
  if (!q) return shown;
  // A search in the countries view also turns up matching disputed areas,
  // territories and Antarctica, so typing "Palestine" or "Greenland" never
  // comes back empty. They stay out of the unfiltered list and its counts.
  const extra =
    filter.kind !== 'countries'
      ? []
      : [...disputedOnly, ...territoriesOnly, ...othersOnly].filter((c) => matchesPlace(c) && c.key.includes(q));
  // Names that start with the search first, then names with it anywhere, then
  // places found by their country's name ("united states" finds Guam).
  const rank = (c) => {
    const n = fold(c.name);
    return n.startsWith(q) ? 0 : n.includes(q) ? 1 : 2;
  };
  return [...shown, ...extra].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function renderList() {
  const shown = visible();
  const pool = KINDS[filter.kind].list;
  const counted = shown.filter((c) => pool.includes(c)).length;
  const { noun } = KINDS[filter.kind];
  countryCount.textContent = counted === pool.length ? `${pool.length} ${noun}` : `${counted} of ${pool.length} ${noun}`;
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
      const tag = c.of ?? (c.disputed && filter.kind !== 'disputed' ? 'disputed' : filter.region ? '' : c.region);
      b.append(c.name, Object.assign(document.createElement('span'), { textContent: tag }));
      li.append(b);
      return li;
    }),
  );
}

function setFilter(continent, region, kind) {
  Object.assign(filter, { continent, region, kind });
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

// ---------- learn mode ----------

// Everything that can be learned: countries, territories and disputed areas
// (not Antarctica).
const learnable = entries.filter((c) => !c.other && INFO[c.name]);
learn = createLearn({
  map,
  places: learnable,
  info: INFO,
  flagUrl,
  // Two flags drawn the same are the same flag.
  flagKey: (name) => (INFO[name] && flagSvgs?.[INFO[name].flag]) ?? INFO[name]?.flag ?? name,
  flagsReady,
  factsOf: (name) => factNodes(name, { links: false }),
  // For Earth's tile, a globe rising out of it.
  land: feature(topo, topo.objects.land),
  onStart() {
    openPanel(null);
    map.clearSelection();
    hoverLabel.hidden = true;
    document.body.classList.add('learning');
  },
  onEnd() {
    document.body.classList.remove('learning');
  },
});


// ---------- info sidebar ----------

const areaFormat = (km2) =>
  `${km2.toLocaleString('en', { maximumFractionDigits: km2 < 10 ? 2 : 0 })} km²`;

// A button that selects another place on the map (a neighbor, the owner).
function placeLink(name) {
  const b = document.createElement('button');
  b.className = 'place';
  b.textContent = name;
  b.addEventListener('click', () => map.selectByName(name));
  return b;
}

// Width the docked sidebar covers: --side is only set on screens wide enough
// to dock it, and 0 otherwise (floating card, phone sheet).
const docked = matchMedia('(min-width: 720px)');
const sideWidth = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--side')) || 0;
// Learn's decks and cards sit where the sidebar docks, so take the same room.
const syncInset = (animate) => map.setInset(info.hidden && view !== 'learn' ? 0 : sideWidth(), { animate });
docked.addEventListener('change', () => syncInset(false));

// On narrow screens the decks, a quiz card and a place's details are sheets
// over the bottom of the map, so the map centers itself in the room above
// them, below the top bar. The sheets change height as their content does
// (a card growing once answered), and the map eases along.
const topBar = $('.bar.top');
const sheets = [$('#learn'), $('#card'), info];
const isSheet = (el) => (el === info ? phone.matches : !docked.matches);
let insetYReady = false;
function syncInsetY() {
  const open = sheets.filter((el) => !el.hidden && isSheet(el));
  // A sheet pulled down (sheet.js) only covers what still shows of it.
  const bottom = Math.round(Math.max(0, ...open.map((el) => el.offsetHeight - (+el.dataset.offset || 0))));
  const top = bottom ? topBar.offsetHeight : 0;
  map.setInsetY(top, bottom, { animate: insetYReady });
}
let insetYQueued = false;
const queueInsetY = () => {
  if (insetYQueued) return;
  insetYQueued = true;
  requestAnimationFrame(() => {
    insetYQueued = false;
    syncInsetY();
    insetYReady = true;
  });
};
const sheetSize = new ResizeObserver(queueInsetY);
const sheetShown = new MutationObserver(queueInsetY);
for (const el of sheets) {
  sheetSize.observe(el);
  sheetShown.observe(el, { attributes: true, attributeFilter: ['hidden', 'data-offset'] });
}
phone.addEventListener('change', queueInsetY);
docked.addEventListener('change', queueInsetY);

const ease = getComputedStyle(document.documentElement).getPropertyValue('--ease').trim() || 'ease-in-out';

function showInfo(name) {
  const c = name && byName.get(name);
  const wasOpen = !info.hidden;
  // On close the old content stays, so it slides out with the panel.
  info.hidden = !c;
  syncInset(true);
  if (!c) return;
  const facts = INFO[name];
  // Switching places in an open sidebar crossfades: a snapshot of the old
  // panel sits on top and fades out, revealing the new one. Whatever didn't
  // change (the header, usually) shows no change at all.
  if (wasOpen && !matchMedia('(prefers-reduced-motion: reduce)').matches) crossfadeInfo();

  infoKind.textContent = c.disputed ? 'Disputed' : c.of ? 'Territory' : c.other ? 'Continent' : 'Country';
  infoName.textContent = name;
  const official = facts?.official;
  infoOfficial.hidden = !official || official === name;
  infoOfficial.textContent = official ?? '';
  const say = sayFor(name);
  infoSay.hidden = !say;
  infoSayText.textContent = say?.shown ?? '';
  infoSayBtn.dataset.url = say?.url ?? '';
  infoSayBtn.setAttribute('aria-label', `Say ${name}`);
  showFlag(name, facts);

  infoFacts.replaceChildren(...factNodes(name));
  info.scrollTop = 0;
}

// A place's facts, as the <dt>/<dd> pairs of a <dl class="facts">: the
// sidebar's, and Learn's once a card is answered. `links` makes the places
// named in them clickable.
function factNodes(name, { links = true } = {}) {
  const c = byName.get(name);
  if (!c) return [];
  const facts = INFO[name];
  const place = (n) => (links ? placeLink(n) : n);
  const rows = [
    ['Belongs to', c.of && place(c.of)],
    ['Continent', c.other ? name : c.continent],
    ['Region', c.region],
    [facts?.capital.length > 1 ? 'Capitals' : 'Capital', facts?.capital.join(', ')],
    ['Area', facts?.area && areaFormat(facts.area)],
    [facts?.languages.length > 1 ? 'Languages' : 'Language', facts?.languages.join(', ')],
    [facts?.currencies.length > 1 ? 'Currencies' : 'Currency', facts?.currencies.join(', ')],
    ['Borders', facts?.borders.length && facts.borders.flatMap((n, i) => [...(i ? [', '] : []), place(n)])],
  ];
  return rows
    .filter(([, v]) => v)
    .flatMap(([label, v]) => {
      const dd = document.createElement('dd');
      dd.append(...[v].flat());
      return [Object.assign(document.createElement('dt'), { textContent: label }), dd];
    });
}

function crossfadeInfo() {
  const ghost = info.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.removeAttribute('aria-live');
  for (const el of ghost.querySelectorAll('[id]')) el.removeAttribute('id');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  // No slide-in from @starting-style; the snapshot just sits where the panel is.
  Object.assign(ghost.style, { transition: 'none', pointerEvents: 'none', zIndex: 6 });
  info.after(ghost);
  ghost.scrollTop = info.scrollTop;
  ghost.animate({ opacity: [1, 0] }, { duration: 220, easing: ease }).finished.finally(() => ghost.remove());
}

// The flag keeps its own proportions (Nepal, Qatar); CSS sizes it from --r.
function showFlag(name, facts) {
  infoFlagBox.hidden = !facts;
  if (!facts) return;
  infoFlagBox.style.setProperty('--r', facts.ratio);
  infoFlag.alt = `Flag of ${name}`;
  const url = flagUrl(facts.flag);
  if (url) infoFlag.src = url;
  else {
    // Only before flags.json has arrived: keep the space, fill it when it does.
    infoFlag.removeAttribute('src');
    flagsReady.then(() => {
      if (selectedName === name) infoFlag.src = flagUrl(facts.flag) ?? '';
    }, () => (infoFlagBox.hidden = true));
  }
  // Neighbors are likely next.
  for (const b of facts.borders) warmFlag(b);
}

countryList.addEventListener('pointerover', (e) => warmFlag(e.target.closest('button[data-name]')?.dataset.name));

$('#info-close').addEventListener('click', () => map.clearSelection());
infoSayBtn.addEventListener('click', () => play(infoSayBtn.dataset.url));

// ---------- offline cache ----------

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Registered once everything is in, so its install never competes with the
  // downloads; by then the data files are in its cache already.
  allLoaded.then(() => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)).catch(() => {});
}

// ---------- views ----------

const viewsNav = $('.views');
// `initial` is the page starting up: everything lands in place, unanimated.
function setView(next, { initial = false } = {}) {
  // Explore's sidebar open and Learn's decks coming in: one fades in over the
  // other, in place, rather than one sliding out and the other in.
  if (!initial && next === 'learn' && view === 'explore' && !info.hidden) swapSide();
  view = next;
  document.body.classList.toggle('view-learn', next === 'learn');
  document.body.classList.toggle('view-explore', next === 'explore');
  // The pill slides across to the view picked.
  viewsNav.dataset.dir = next === 'learn' ? 'left' : 'right';
  viewsNav.style.setProperty('--i', next === 'learn' ? 0 : 1);
  for (const a of document.querySelectorAll('.views a')) {
    a.setAttribute('aria-current', String(a.id === `${next}-link` ? 'page' : false));
  }
  openPanel(null);
  hoverLabel.hidden = true;
  map.clearSelection();
  if (next === 'learn') learn.show({ initial });
  else learn.hide();
  syncInset(!initial);
}

// Same page, so the links just change the URL.
function linkTo(el, url, to) {
  el.href = url;
  el.addEventListener('click', (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (view === to) return;
    history.pushState(null, '', url);
    setView(to);
  });
}
linkTo($('#learn-link'), learnUrl, 'learn');
linkTo($('#explore-link'), exploreUrl, 'explore');
addEventListener('popstate', () => setView(viewFromUrl()));
setView(view, { initial: true });
// Transitions back on once the starting state has been drawn (index.html).
requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('booting')));

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (openNow()) openPanel(null);
  // Not in Learn, where it would take the answer away.
  else if (view === 'explore') map.clearSelection();
});
