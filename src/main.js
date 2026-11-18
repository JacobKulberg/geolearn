import { createMap } from './map.js';
import { settings, PRESETS } from './settings.js';
import { isHex } from './color.js';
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

const startAccent = isHex(settings.get('accent')) ? settings.get('accent') : PRESETS[0].hex;

const map = createMap(canvas, {
  topo: await topoReady,
  mode: settings.get('mode') === 'flat' ? 'flat' : 'globe',
  accent: startAccent,
  onHover(name, x, y) {
    if (!name) {
      hoverLabel.hidden = true;
      return;
    }
    hoverLabel.textContent = name;
    hoverLabel.hidden = false;
    // Keep the label on screen near the right/bottom edges.
    const r = hoverLabel.getBoundingClientRect();
    const left = x + 14 + r.width > innerWidth ? x - 14 - r.width : x + 14;
    const top = y + 18 + r.height > innerHeight ? y - 10 - r.height : y + 18;
    hoverLabel.style.transform = `translate(${left}px, ${top}px)`;
  },
  onSelect(name) {
    selectedEl.textContent = name ?? '';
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

// ---------- settings panel ----------

function setPanel(open) {
  panel.hidden = !open;
  scrim.hidden = !open;
  settingsBtn.setAttribute('aria-expanded', String(open));
}

settingsBtn.addEventListener('click', () => setPanel(panel.hidden));
scrim.addEventListener('click', () => setPanel(false));
canvas.addEventListener('pointerdown', () => setPanel(false));

// ---------- offline cache ----------

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Registered after the map is up, so it never competes with first paint.
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!panel.hidden) setPanel(false);
  else map.clearSelection();
});
