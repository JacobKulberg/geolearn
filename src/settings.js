const KEY = 'geolearn:settings';

export const PRESETS = [
  { name: 'Sage', hex: '#b5d6a7' },
  { name: 'Sand', hex: '#e3cf9f' },
  { name: 'Sky', hex: '#9fc4e3' },
  { name: 'Coral', hex: '#eba593' },
  { name: 'Lilac', hex: '#c5b3e6' },
  { name: 'Bone', hex: '#e4e1d8' },
];

const DEFAULTS = {
  accent: PRESETS[0].hex,
  mode: 'globe',
  // Learn: the decks picked, and how it asks.
  decks: ['c:Europe'],
  skills: ['map'],
  territories: false,
  // After a right answer, move on by itself (after AUTO_MS) or wait for Next.
  autoNext: true,
};

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

const state = load();
const listeners = new Set();

export const settings = {
  get(key) {
    return state[key];
  },
  set(key, value) {
    if (state[key] === value) return;
    state[key] = value;
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* storage unavailable, keep in memory */
    }
    listeners.forEach((fn) => fn(key, value));
  },
  // Only the accent: the rest is what you've picked, not how it looks.
  reset() {
    this.set('accent', DEFAULTS.accent);
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

