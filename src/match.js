// Typed answers: forgiving about case, accents, punctuation, "the", "St."
// and small typos, and knowing the names people actually use.

// Other names → the map's name.
const ALIASES = {
  'United States': ['usa', 'us', 'united states of america', 'america', 'the states'],
  'United Kingdom': ['uk', 'britain', 'great britain', 'gb'],
  "Côte d'Ivoire": ['ivory coast'],
  Czechia: ['czech republic'],
  Myanmar: ['burma'],
  'Democratic Republic of the Congo': ['drc', 'dr congo', 'congo kinshasa', 'democratic republic of congo', 'congo dr'],
  Congo: ['republic of the congo', 'republic of congo', 'congo brazzaville'],
  'Timor-Leste': ['east timor'],
  Eswatini: ['swaziland'],
  'North Macedonia': ['macedonia'],
  Netherlands: ['holland'],
  'Cabo Verde': ['cape verde'],
  'Vatican City': ['vatican', 'holy see'],
  'United Arab Emirates': ['uae', 'emirates'],
  'São Tomé and Príncipe': ['sao tome', 'sao tome and principe'],
  Turkey: ['turkiye'],
  Micronesia: ['federated states of micronesia', 'fsm'],
  'Bosnia and Herzegovina': ['bosnia'],
  'Central African Republic': ['car'],
  'Papua New Guinea': ['png'],
  'South Korea': ['korea', 'republic of korea'],
  'North Korea': ['dprk'],
  China: ['prc', 'peoples republic of china'],
  Taiwan: ['roc', 'republic of china'],
  Russia: ['russian federation'],
  'Saint Vincent and the Grenadines': ['saint vincent', 'svg'],
  'Saint Kitts and Nevis': ['saint kitts'],
  'Trinidad and Tobago': ['trinidad'],
  'Antigua and Barbuda': ['antigua'],
  'Falkland Islands': ['falklands', 'malvinas'],
  'U.S. Virgin Islands': ['us virgin islands', 'usvi'],
  'British Virgin Islands': ['bvi'],
  Macao: ['macau'],
  'Faroe Islands': ['faroes', 'faeroe islands'],
  'Christmas Island and Cocos Islands': ['christmas island', 'cocos islands'],
  'Heard Island and McDonald Islands': ['heard island'],
  'South Georgia and the South Sandwich Islands': ['south georgia'],
  'Turks and Caicos Islands': ['turks and caicos'],
  'Wallis and Futuna': ['wallis'],
  Palestine: ['state of palestine', 'palestinian territories'],
  Gambia: ['the gambia'],
  Bahamas: ['the bahamas'],
};

export const norm = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bst\.?\s/g, 'saint ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^the /, '')
    .trim();

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

const allowed = (n) => (n >= 10 ? 2 : n >= 5 ? 1 : 0);

// `names` are every place that could be an answer.
export function createMatcher(names) {
  // Every spelling → the place.
  const exact = new Map();
  for (const name of names) exact.set(norm(name), name);
  for (const [name, list] of Object.entries(ALIASES)) {
    if (!names.includes(name)) continue;
    for (const a of list) if (!exact.has(norm(a))) exact.set(norm(a), name);
  }
  const keys = [...exact.keys()];

  return {
    // What a typed answer names: a place, exactly or near enough, or null.
    // A typo that's as close to `prefer` (the right answer) as to anything
    // else counts as `prefer`; an exact match of another place never does.
    // Only a name spelled right (case, accents and punctuation aside), or a
    // known other name for it (USA, Ivory Coast…).
    exact(text) {
      return exact.get(norm(text)) ?? null;
    },
    resolve(text, prefer) {
      const t = norm(text);
      if (!t) return null;
      if (exact.has(t)) return exact.get(t);
      if (prefer) {
        for (const [k, name] of exact) if (name === prefer && distance(t, k) <= allowed(k.length)) return prefer;
      }
      let best = null;
      let bestD = Infinity;
      for (const k of keys) {
        const d = distance(t, k);
        if (d <= allowed(k.length) && d < bestD) [best, bestD] = [exact.get(k), d];
      }
      return best;
    },
    // Up to `n` places for a partial answer: names starting with it first,
    // then any word starting with it. Not the near-misses, which would
    // spell the answer out.
    suggest(text, n = 5) {
      const t = norm(text);
      if (t.length < 2) return [];
      const starts = new Set();
      const words = new Set();
      for (const [k, name] of exact) {
        if (k.startsWith(t)) starts.add(name);
        else if (k.includes(` ${t}`)) words.add(name);
      }
      const sorted = (set) => [...set].sort((a, b) => a.localeCompare(b));
      return [...new Set([...sorted(starts), ...sorted(words)])].slice(0, n);
    },
  };
}
