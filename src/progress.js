// What you know, saved between visits, and the scheduler that decides what
// to ask next.
//
// A card is one thing to know about one place: where it is on the map, what
// its flag looks like, or which flag is its. Each card climbs five levels,
// each with five bars, colored red, orange, yellow, light green, then green.
// It's saved as points, 1 to 25: level 1 bar 1 is 1, up to level 5 bar 5,
// 25, which is mastered. Never asked is 0, but counts (and shows) as 1: a
// card never has fewer than one bar.
//
//   right          two bars up, but never past the level's fifth bar
//   at 5 bars, right   up a level, starting again at 1 bar
//   wrong          a bar down, for this place and for the one answered
//                  instead (so both get asked till they're told apart);
//                  from 1 bar that's the level below at 5
//   I don't know   two bars down
//
// The question gets harder at every level (see modeOf), so mastered means
// the hardest forms have been answered right again and again.
//
// The whole world keeps its own progress, apart from the continents and
// starred places: knowing Europe on its own doesn't count towards knowing
// the world.
//
// A session keeps going until every card in it is mastered: no exceptions,
// and no due dates either. Nothing waits for minutes or days; the spacing all
// happens inside the session, counted in cards rather than time. The higher a
// card's level, the longer until it comes back. New cards come in while
// you're keeping up, and wait while you're struggling. Once a whole deck is
// mastered, a session over it asks each card once more, and a miss sends it
// back to climbing. Until then, mastered cards still come up now and then
// (at most one question in REVIEW_EVERY), each once a session; a miss sends
// it back to climbing too. One mastered during the session comes back once,
// REVIEW_GAP cards later.

const KEY = 'geolearn:progress2';
// The old five-step levels, moved over to the start of the same level.
const OLD_KEY = 'geolearn:progress';

export const SKILLS = {
  map: { title: 'Know it on the map', short: 'Map' },
  flag: { title: 'Know the flag', short: 'Flags' },
};
export const LEVELS = 5;
export const BARS = 5;
export const MAX = LEVELS * BARS;

// The level (1 to 5) and bars (1 to 5) of a card's points.
export const tierOf = (p) => (p <= 0 ? 1 : Math.ceil(p / BARS));
export const barsOf = (p) => (p <= 0 ? 1 : p - (tierOf(p) - 1) * BARS);

// Points after a right answer, a wrong one, or "I don't know".
export function rightFrom(p) {
  p = Math.max(1, p);
  const t = tierOf(p);
  const b = barsOf(p);
  if (b < BARS) return (t - 1) * BARS + Math.min(BARS, b + 2);
  return t < LEVELS ? p + 1 : MAX;
}
export const wrongFrom = (p, by = 1) => Math.max(1, p - by);

// How a card is asked at a level:
//   name       the place lit up on the map; choose its name
//   find       the name; click it on the map, among its continent
//   find-hard  the name; click it, anywhere in the world
//   name-type  the place lit up on the map; type its name (at the top
//              level with no suggestions and no allowance for typos; see
//              exactAt)
//   pick         a name; pick its flag from four
//   choice       a flag; choose its name from four
//   choice-alike a flag; choose its name from four whose flags look like it
//   type         a flag; type its name (at the top level, exactly)
export function modeOf(skill, p) {
  const t = tierOf(p);
  if (skill === 'map') return ['name', 'find', 'find-hard', 'name-type', 'name-type'][t - 1];
  return ['pick', 'choice', 'choice-alike', 'type', 'type'][t - 1];
}

// The top level: the name typed in full and spelled right, with no
// suggestions to pick from.
export const exactAt = (skill, p) => tierOf(p) >= LEVELS;

// Cards before one comes back, by its level.
const GAPS = { 1: 2, 2: 3, 3: 5, 4: 8, 5: 12 };
// New cards wait while this many seen cards are still on the first level.
const WINDOW = 4;
// At most one question in this many is a mastered card, checked.
const REVIEW_EVERY = 5;
// A card mastered in the session is checked again this many cards later.
const REVIEW_GAP = 30;

// ---------- saved levels ----------

// { "map:Chad": { l: points, n: times asked, m: times missed, t: last asked } },
// with "w:" in front for the whole world's.
function load() {
  try {
    const now = localStorage.getItem(KEY);
    if (now) return mergeFlags(JSON.parse(now) ?? {});
    const old = JSON.parse(localStorage.getItem(OLD_KEY)) ?? {};
    for (const c of Object.values(old)) c.l = c.l > 0 ? (c.l - 1) * BARS + 1 : 0;
    return mergeFlags(old);
  } catch {
    return {};
  }
}
// Naming a flag and picking one used to be two cards; now they're one,
// starting from whichever was further along. And some places were renamed.
const RENAMED = {
  Vatican: 'Vatican City',
  'United States of America': 'United States',
  'São Tomé and Principe': 'São Tomé and Príncipe',
  Åland: 'Åland Islands',
};
function mergeFlags(all) {
  for (const k of Object.keys(all)) {
    const i = k.indexOf(':', k.startsWith('w:') ? 2 : 0);
    const to = RENAMED[k.slice(i + 1)];
    if (to) {
      all[`${k.slice(0, i + 1)}${to}`] ??= all[k];
      delete all[k];
    }
  }
  for (const k of Object.keys(all)) {
    const m = /^(w:)?pick:(.*)$/.exec(k);
    if (!m) continue;
    const f = `${m[1] ?? ''}flag:${m[2]}`;
    if (!all[f] || all[k].l > all[f].l) all[f] = all[k];
    delete all[k];
  }
  return all;
}
let cards = load();
const listeners = new Set();

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(cards));
  } catch {
    /* storage unavailable, keep in memory */
  }
  listeners.forEach((fn) => fn());
}

// `scope` is 'local' (continents and starred), 'world', or, to read only,
// 'any' (whichever is further along).
const id = (skill, name, scope) => `${scope === 'world' ? 'w:' : ''}${skill}:${name}`;

export const progress = {
  level(skill, name, scope = 'local') {
    if (scope === 'any') return Math.max(this.level(skill, name, 'local'), this.level(skill, name, 'world'));
    return cards[id(skill, name, scope)]?.l ?? 0;
  },
  // A place's points averaged over the skills given, 0 to 1.
  mastery(skills, name, scope) {
    if (!skills.length) return 0;
    return skills.reduce((sum, s) => sum + this.level(s, name, scope), 0) / (skills.length * MAX);
  },
  // The saved record as it is, and putting one back (to undo an answer).
  record: (skill, name, scope) => cards[id(skill, name, scope)] ?? null,
  restore(skill, name, scope, record) {
    if (record) cards[id(skill, name, scope)] = record;
    else delete cards[id(skill, name, scope)];
    save();
  },
  set(skill, name, scope, level, missed) {
    const k = id(skill, name, scope);
    const c = cards[k] ?? { l: 0, n: 0, m: 0, t: 0 };
    cards[k] = { l: level, n: c.n + 1, m: c.m + (missed ? 1 : 0), t: Date.now() };
    save();
  },
  reset() {
    cards = {};
    save();
  },
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

// ---------- a session ----------

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// What a session over these cards ({ skill, name, scope }) would ask:
// everything not yet mastered, or, once it all is, everything once more.
const levelOf = (c) => progress.level(c.skill, c.name, c.scope);
export function plan(all) {
  const learn = all.filter((c) => levelOf(c) < MAX);
  return { learn, review: !learn.length, total: learn.length || all.length };
}

// Runs one session over `all` cards. next() gives the card to ask, or null
// once everything is mastered; answer() scores it.
export function createSession(all) {
  const { learn, review } = plan(all);
  const level = levelOf;
  const key = (c) => `${c.skill}:${c.name}`;
  const cards = new Map(all.map((c) => [key(c), c]));

  // Cards already on their way up come first, then new ones.
  const queue = review
    ? shuffle(all)
    : [...shuffle(learn.filter((c) => level(c) > 0)), ...shuffle(learn.filter((c) => level(c) === 0))];
  const total = queue.length;
  // Entries are { card, due, seen, where }, `where` naming the list they're in.
  const active = []; // brought in, not mastered yet
  const pool = []; // mastered, to be checked once
  const lists = { active, pool };
  if (!review) {
    for (const card of shuffle(all.filter((c) => level(c) >= MAX))) {
      pool.push({ card, due: 0, seen: true, where: 'pool' });
    }
  }
  let turn = 0;
  let lastReview = 0;
  let current = null;
  const recent = []; // the last places asked, not to repeat right away
  const results = { done: 0, right: 0, wrong: 0, firstTry: 0, missedNames: new Map() };
  let last = null; // how things stood before the last answer, to take it back

  const struggling = () => active.filter((a) => a.seen && tierOf(level(a.card)) === 1).length;
  const notRecent = (a) => !recent.includes(a.card.name);
  const soonest = () => [...active].sort((a, b) => a.due - b.due);

  // Takes an entry out of its list and puts it in another, or in none.
  function move(a, where) {
    if (a.where) {
      const list = lists[a.where];
      const i = list.indexOf(a);
      if (i >= 0) list.splice(i, 1);
    }
    a.where = where;
    if (where) lists[where].push(a);
  }

  function bringIn() {
    // Not a place just asked about (the map answer shows the flag, and the
    // other way round), if that can be helped.
    const i = Math.max(0, queue.findIndex((c) => !recent.includes(c.name)));
    const a = { card: queue.splice(i, 1)[0], due: turn, seen: false, where: null };
    move(a, 'active');
    return a;
  }

  function next() {
    if (current) return current.card;
    last = null;
    if (!active.length && !queue.length) return null;
    const check =
      turn - lastReview >= REVIEW_EVERY ? pool.find((a) => a.due <= turn && notRecent(a)) : null;
    const due = active.filter((a) => a.due <= turn).sort((a, b) => a.due - b.due);
    current =
      check ??
      due.find(notRecent) ??
      // Nothing due: something new, if you're keeping up.
      (queue.length && struggling() < WINDOW ? bringIn() : null) ??
      // Otherwise the next one along comes a little early.
      soonest().find(notRecent) ??
      (queue.length ? bringIn() : null) ??
      due[0] ??
      soonest()[0] ??
      null;
    if (!current) return null;
    if (current === check) lastReview = turn;
    recent.push(current.card.name);
    // With only a couple of places left, they have to come round again.
    while (recent.length > Math.min(2, active.length + queue.length - 1)) recent.shift();
    return current.card;
  }

  // The place answered instead loses a bar too. If it's in this deck and was
  // mastered already, it comes back in to be won again.
  function knockBack(other) {
    const record = progress.record(other.skill, other.name, other.scope);
    const was = record?.l ?? 0;
    if (!was) return null;
    progress.set(other.skill, other.name, other.scope, wrongFrom(was), true);
    let readded = null;
    const c = cards.get(key(other));
    if (c && was >= MAX && !active.some((a) => a.card === c) && !queue.includes(c)) {
      readded = pool.find((a) => a.card === c) ?? { card: c, due: 0, seen: true, where: null };
      readded.was = { where: readded.where, due: readded.due };
      readded.due = turn + GAPS[tierOf(MAX - 1)];
      move(readded, 'active');
      if (review) results.done--;
    }
    return { other, record, readded };
  }

  // Scores the current card and returns its new points. `other` is the card
  // of the place answered instead, if any; `unknown` is "I don't know".
  function answer(right, { other = null, unknown = false } = {}) {
    const a = current;
    if (!a) return 0;
    current = null;
    turn++;
    const { skill, name, scope } = a.card;
    const was = level(a.card);
    const first = !a.seen;
    last = {
      a,
      right,
      seen: a.seen,
      due: a.due,
      where: a.where,
      turn: turn - 1,
      record: progress.record(skill, name, scope),
    };
    a.seen = true;

    let now;
    if (right) {
      results.right++;
      if (first) results.firstTry++;
      now = rightFrom(was);
    } else {
      results.wrong++;
      results.missedNames.set(name, (results.missedNames.get(name) ?? 0) + 1);
      now = wrongFrom(was, unknown ? 2 : 1);
    }
    progress.set(skill, name, scope, now, !right);
    if (!right && other) last.knock = knockBack(other);

    if (now < MAX) {
      a.due = turn + GAPS[tierOf(now)];
      move(a, 'active');
    } else if (a.where === 'active') {
      // Just mastered: checked once more, a good while later.
      results.done++;
      a.due = turn + REVIEW_GAP;
      move(a, review ? null : 'pool');
    } else move(a, null); // a mastered card, checked: done for this session
    return now;
  }

  // The last answer was marked wrong but was right (a slip of the mouse, a
  // typo): takes it back and scores it right instead. Returns the new points.
  function override() {
    if (!last || last.right) return null;
    const { a, record, knock } = last;
    const { skill, name, scope } = a.card;
    results.wrong--;
    const n = results.missedNames.get(name) - 1;
    if (n > 0) results.missedNames.set(name, n);
    else results.missedNames.delete(name);
    progress.restore(skill, name, scope, record);
    if (knock) {
      const { other, record: r, readded } = knock;
      progress.restore(other.skill, other.name, other.scope, r);
      if (readded) {
        readded.due = readded.was.due;
        move(readded, readded.was.where);
        if (review) results.done++;
      }
    }
    Object.assign(a, { seen: last.seen, due: last.due });
    move(a, last.where);
    turn = last.turn;
    current = a;
    return answer(true);
  }

  return {
    next,
    answer,
    override,
    total,
    review,
    // How far through the whole deck, counting cards mastered before the
    // session began: in a review, cards done; otherwise points climbed.
    size: review ? total : all.length,
    get score() {
      if (review) return results.done / Math.max(1, total);
      return all.reduce((sum, c) => sum + level(c), 0) / (MAX * Math.max(1, all.length));
    },
    get done() {
      return review ? results.done : all.filter((c) => level(c) >= MAX).length;
    },
    results,
  };
}
