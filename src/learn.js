import { CONTINENTS } from './regions.js';
import { settings } from './settings.js';
import { progress, createSession, plan, modeOf, exactAt, SKILLS, MAX, BARS, LEVELS, tierOf, barsOf } from './progress.js';
import { createMatcher } from './match.js';
import { createLandGlobe } from './globe.js';
import { mix, isHex } from './color.js';
import { swapSide } from './motion.js';
import { bottomSheet } from './sheet.js';
import { sayFor, play } from './say.js';

// Learn mode, the heart of the app. The home screen picks what to learn:
// decks (any of the six continents, or Earth, the whole world, on its own:
// the final boss) and whether that's the map, flags or both. A session then runs until
// every card in it is mastered, with the spacing done by progress.js. On the
// home screen the map is tinted by how well you know each place in the decks;
// during a quiz it isn't, since that would hint where to look.
//
// The card keeps still: everything an answer reveals has its space kept for
// it while the question is up, and fades in, so nothing jumps. The map waits
// a moment before it moves, so the card and the map never move at once.

const CHOICES = 4;
// How long the map waits after an answer before flying to it.
const FLY_DELAY = 420;
const OUT_MS = 130;
const IN_MS = 260;
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.flat().filter((k) => k != null && k !== false));
  return e;
};
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const PRESETS = { map: ['map'], flags: ['flag'], mix: ['map', 'flag'] };
const PRESET_ORDER = ['map', 'flags', 'mix'];

// `places` are every place that can be learned (no Antarctica), each with its
// continent and region, and `disputed` / `of` for the ones that aren't
// countries. `flagKey` says which flags look the same (Australia's is Heard
// Island's too).
export function createLearn({ map, places, info, flagUrl, flagKey, flagsReady, factsOf, land, onStart, onEnd }) {
  const home = $('#learn');
  const card = $('#card');

  const byName = new Map(places.map((p) => [p.name, p]));
  const isCountry = (p) => !p.disputed && !p.of;
  // What to call them: "countries", territories included, as ISO 3166 does.
  const noun = (n = 2) => (n === 1 ? 'country' : 'countries');
  const one = () => 'country';
  const pool = () => places.filter((p) => settings.get('territories') || isCountry(p));
  const matcher = createMatcher(places.map((p) => p.name));
  const preset = () => {
    // 'pick' was its own skill once, now part of 'flag'.
    const s = [...new Set((settings.get('skills') ?? []).map((k) => (k === 'pick' ? 'flag' : k)))];
    return PRESET_ORDER.find((k) => PRESETS[k].length === s.length && PRESETS[k].every((x) => s.includes(x))) ?? 'map';
  };
  const skills = () => PRESETS[preset()];

  // ---------- decks ----------

  // Keys: 'world' (Earth) and 'c:<continent>'.
  const valid = (k) => k === 'world' || (k.startsWith('c:') && CONTINENTS.includes(k.slice(2)));
  function namesOf(key) {
    const all = pool();
    if (key === 'world') return all.map((p) => p.name);
    if (key.startsWith('c:')) return all.filter((p) => p.continent === key.slice(2)).map((p) => p.name);
    return [];
  }
  const titleOf = (key) => (key === 'world' ? 'Earth' : key.slice(2));
  // Earth is only ever picked alone.
  const picked = () => {
    const keys = (settings.get('decks') ?? []).filter(valid);
    return keys.includes('world') ? ['world'] : keys;
  };
  function selection() {
    const set = new Set();
    for (const k of picked()) for (const n of namesOf(k)) set.add(n);
    return [...set];
  }
  function selectionTitle() {
    const keys = picked();
    if (!keys.length) return 'Nothing picked';
    if (keys.length === 1) return titleOf(keys[0]);
    if (keys.length === 2) return `${titleOf(keys[0])} + ${titleOf(keys[1])}`;
    if (keys.length === CONTINENTS.length) return 'All continents';
    return `${keys.length} continents`;
  }
  // Earth keeps its own progress, apart from the continents' (see
  // progress.js).
  const scopeOfKey = (key) => (key === 'world' ? 'world' : 'local');
  const scopeOfPicked = () => (picked().includes('world') ? 'world' : 'local');
  const cardsFor = (names, sk = skills(), scope = scopeOfPicked()) =>
    sk.flatMap((skill) => names.map((name) => ({ skill, name, scope })));

  // How far along a set of names is: cards mastered, and how many are at
  // each level (1 to 5) for the bar.
  function tally(names, sk = skills(), scope = scopeOfPicked()) {
    const t = { mastered: 0, total: 0, points: 0, by: [0, 0, 0, 0, 0, 0] };
    for (const skill of sk) {
      for (const n of names) {
        const p = progress.level(skill, n, scope);
        t.total++;
        t.points += p;
        if (p > 0) t.by[tierOf(p)]++;
        if (p >= MAX) t.mastered++;
      }
    }
    t.pct = t.total ? Math.round((100 * t.points) / (MAX * t.total)) : 0;
    return t;
  }

  function bar(t, into = null) {
    const pct = (n) => `${t.total ? (100 * n) / t.total : 0}%`;
    // Updated in place, so the segments ease to their new widths.
    if (into) {
      [5, 4, 3, 2, 1].forEach((l, i) => (into.children[i].style.width = pct(t.by[l])));
      return into;
    }
    return el(
      'span',
      { className: 'bar-stack', ariaHidden: 'true' },
      ...[5, 4, 3, 2, 1].map((l) => el('i', { className: `l${l}`, style: `width:${pct(t.by[l])}` })),
    );
  }

  // ---------- home screen ----------

  // Earth's tile: the top of the globe rising out of the bottom of it,
  // turning slowly while the decks are in view. Only the land and graticule
  // move, so the glow, ocean and rim are drawn once into a layer of their
  // own; the land is a thinned copy, drawn by the globe's own fast renderer.
  const earthArt = (() => {
    const canvas = el('canvas', { className: 'earth-art', ariaHidden: 'true' });
    const ctx = canvas.getContext('2d');
    const globe = createLandGlobe(land, 0.3);
    const back = document.createElement('canvas');
    let backKey = '';
    let landColor = '';
    let lon = -10;
    let raf = 0;
    let last = 0;
    let inView = true;
    // The canvas is taller than the cap by PAD, room for the glow above it,
    // which would otherwise be cut flat at the canvas top.
    const PAD = 26;

    function draw() {
      const dpr = Math.min(2, devicePixelRatio || 1);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      const W = Math.round(w * dpr);
      const H = Math.round(h * dpr);
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      // A circle whose cap, h tall, meets the bottom edge well inside the
      // tile's rounded corners, so none of it is cut off; tilted so the cap
      // shows the tropics up to the mid north.
      const cap = h - PAD;
      const c = w * 0.84;
      const r = (c * c) / (8 * cap) + cap / 2;
      const cx = w / 2;
      const cy = r + PAD;
      const key = `${W}x${H}`;
      if (key !== backKey) {
        backKey = key;
        back.width = W;
        back.height = H;
        const b = back.getContext('2d');
        b.setTransform(dpr, 0, 0, dpr, 0, 0);
        // The atmosphere: a soft glow round the rim.
        b.save();
        b.shadowColor = 'rgb(159 196 227 / 0.55)';
        b.shadowBlur = 18;
        b.beginPath();
        b.arc(cx, cy, r, 0, 2 * Math.PI);
        b.fillStyle = '#0e1619';
        b.fill();
        b.restore();
        // Ocean, darker towards the bottom.
        const sea = b.createLinearGradient(0, PAD, 0, h);
        sea.addColorStop(0, '#16242a');
        sea.addColorStop(1, '#0b1114');
        b.fillStyle = sea;
        b.fill();
      }
      if (!landColor) {
        const a = getComputedStyle(canvas).getPropertyValue('--accent').trim();
        landColor = mix('#4d5a52', isHex(a) ? a : '#b5d6a7', 0.55);
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(back, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      globe.project(-lon, -50, r, cx, cy);
      ctx.beginPath();
      globe.strokeGraticule(ctx);
      ctx.strokeStyle = 'rgb(255 255 255 / 0.05)';
      ctx.lineWidth = 0.6;
      ctx.stroke();
      ctx.beginPath();
      globe.fillLand(ctx);
      ctx.fillStyle = landColor;
      ctx.fill();
      // A thin bright rim, lit from above.
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, 2 * Math.PI);
      ctx.strokeStyle = 'rgb(190 220 240 / 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    const running = () => canvas.isConnected && !home.hidden && !document.hidden && inView;

    function frame(now) {
      raf = 0;
      if (!running()) return;
      // Turning at 4° a second, drawn at about 30 frames a second.
      if (now - last >= 33) {
        lon += last ? ((now - last) / 1000) * 4 : 0;
        last = now;
        draw();
      }
      raf = requestAnimationFrame(frame);
    }

    function start() {
      draw();
      if (reduced() || raf || !running()) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    }
    // Scrolled out of sight (the decks are a sheet on phones), it stops.
    new IntersectionObserver(([e]) => {
      inView = e.isIntersecting;
      if (inView) start();
    }).observe(canvas);
    document.addEventListener('visibilitychange', () => !document.hidden && canvas.isConnected && start());
    addEventListener('resize', () => canvas.isConnected && draw());
    settings.subscribe((k) => {
      if (k !== 'accent') return;
      // The custom property updates first (main.js), then this reads it.
      requestAnimationFrame(() => {
        landColor = '';
        if (canvas.isConnected) draw();
      });
    });
    return { canvas, start };
  })();

  const deckGrid = $('#deck-grid');
  const startBtn = $('#learn-start');
  const startNote = $('#learn-start-note');
  const modeSeg = $('#learn-mode');

  // Continents go together, any number of them; Earth goes alone.
  function toggleDeck(key) {
    let keys = picked();
    if (keys.includes(key)) keys = keys.filter((k) => k !== key);
    else if (key === 'world') keys = ['world'];
    else keys = [...keys.filter((k) => k !== 'world'), key];
    settings.set('decks', keys);
  }

  // How hard each deck is, out of five: how many places, and how obscure.
  const DIFFICULTY = {
    'c:South America': 1,
    'c:North America': 2,
    'c:Oceania': 3,
    'c:Europe': 3,
    'c:Africa': 4,
    'c:Asia': 4,
    world: 5,
  };
  const STAR = 'M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3-4.6-4.4 6.3-.9z';
  function stars(key) {
    const n = DIFFICULTY[key];
    if (!n) return null;
    const wrap = el('span', { className: 'deck-stars', title: `Difficulty: ${n} of 5` });
    wrap.setAttribute('aria-label', `Difficulty ${n} of 5`);
    for (let i = 0; i < 5; i++) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      if (i < n) svg.classList.add('on');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', STAR);
      svg.append(path);
      wrap.append(svg);
    }
    return wrap;
  }

  // Each tile is made once and then updated in place, so picking one, or
  // progress, eases its border and bar rather than redrawing it.
  const tiles = new Map();
  function deckTile(key, { sub, icon, art, className = '' } = {}) {
    const names = namesOf(key);
    const on = picked().includes(key);
    const t = tally(names, skills(), scopeOfKey(key));
    let b = tiles.get(key);
    if (!b) {
      b = el(
        'button',
        { type: 'button' },
        // The percentage beside the title, so the count below has the room.
        el(
          'span',
          { className: 'deck-head' },
          el('span', { className: 'deck-title' }, icon, titleOf(key)),
          el('b', { className: 'deck-pct' }),
        ),
        el('span', { className: 'deck-sub' }, el('span', { className: 'deck-meta' }), stars(key)),
        bar(t),
      );
      if (art) b.prepend(art);
      b.dataset.deck = key;
      tiles.set(key, b);
    }
    b.className = `deck ${className}${t.total && t.mastered === t.total ? ' done' : ''}`.trim();
    const pct = b.querySelector('.deck-pct');
    pct.hidden = !t.total;
    pct.textContent = `${t.pct}%`;
    b.querySelector('.deck-meta').textContent = names.length ? `${names.length} ${noun(names.length)}` : (sub ?? 'empty');
    bar(t, b.querySelector('.bar-stack'));
    b.setAttribute('aria-pressed', String(on));
    return b;
  }

  function renderHome() {
    if (home.hidden) return;
    const sk = skills();

    const p = preset();
    modeSeg.style.setProperty('--i', PRESET_ORDER.indexOf(p));
    for (const b of modeSeg.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.preset === p));

    // Overall: places mastered, per skill (territories too, when they're in),
    // whether on their own continent or in the whole world.
    const countries = pool().map((pl) => pl.name);
    const overall = $('#learn-overall');
    Object.entries(SKILLS).forEach(([skill, s], i) => {
      const t = tally(countries, [skill], 'any');
      let stat = overall.children[i];
      if (!stat) {
        stat = el('span', {}, el('b', {}, '', el('small')), el('span', {}, s.title), bar(t));
        overall.append(stat);
      }
      stat.className = `stat${sk.includes(skill) ? ' on' : ''}`;
      stat.title = `${s.title}: ${noun()} mastered`;
      stat.firstChild.firstChild.textContent = String(t.mastered);
      stat.firstChild.lastChild.textContent = ` / ${t.total}`;
      bar(t, stat.querySelector('.bar-stack'));
    });

    const tilesNow = [
      ...CONTINENTS.map((c) => deckTile(`c:${c}`)),
      deckTile('world', { className: 'earth', art: earthArt.canvas }),
    ];
    if (!deckGrid.children.length) {
      deckGrid.append(...tilesNow.slice(0, -1), el('div', { className: 'deck-or', ariaHidden: 'true' }, el('span', {}, 'or')), tilesNow.at(-1));
    }
    earthArt.start();

    $('#opt-territories').checked = settings.get('territories');
    $('#opt-autonext').checked = settings.get('autoNext');

    const names = selection();
    const pl = plan(cardsFor(names));
    startBtn.disabled = !names.length;
    $('#learn-start-label').textContent = names.length
      ? `${pl.review ? 'Review' : 'Start'} ${selectionTitle()}`
      : 'Pick a deck';
    startNote.textContent = !names.length
      ? ''
      : pl.review
        ? `All ${pl.total} cards mastered`
        : `${pl.learn.length} ${pl.learn.length === 1 ? 'card' : 'cards'} left, ${tally(names).pct}% done`;

    showSelectionOnMap();
  }

  // The map shows the decks picked, tinted, and swings round to them.
  let lastLook = '';
  // Set while the page starts up, so the globe starts out facing the decks.
  let lookNow = false;
  function showSelectionOnMap() {
    const names = selection();
    const sk = skills();
    const scope = scopeOfPicked();
    map.setQuiz({ only: new Set(names), tint: new Map(names.map((n) => [n, progress.mastery(sk, n, scope)])) });
    const look = picked().join('|');
    if (look !== lastLook && !picked().includes('world') && names.length) map.lookAt(names, { animate: !lookNow });
    lastLook = look;
  }

  deckGrid.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-deck]');
    if (b && !b.disabled) toggleDeck(b.dataset.deck);
  });

  modeSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-preset]');
    if (b) settings.set('skills', PRESETS[b.dataset.preset]);
  });
  $('#opt-territories').addEventListener('change', (e) => settings.set('territories', e.target.checked));
  $('#opt-autonext').addEventListener('change', (e) => settings.set('autoNext', e.target.checked));
  $('#opt-reset').addEventListener('click', () => {
    if (confirm('Reset all progress?')) progress.reset();
  });

  startBtn.addEventListener('click', () => start());

  settings.subscribe((key) => {
    if (['decks', 'skills', 'territories'].includes(key)) renderHome();
  });
  progress.subscribe(() => renderHome());

  // ---------- session ----------

  const deckLabel = $('#card-deck');
  const count = $('#card-count');
  const meter = $('#card-meter');
  const body = $('#card-body');
  const flagBox = $('#card-flag-box');
  const flag = $('#card-flag');
  const verdict = $('#card-verdict');
  const nameEl = $('#card-name');
  const sub = $('#card-sub');
  const officialEl = $('#card-official');
  const sayEl = $('#card-say');
  const sayText = $('#card-say-text');
  const factsEl = $('#card-facts');
  const pips = $('#card-pips');
  const choicesEl = $('#card-choices');
  const typed = $('#card-typed');
  const typedInput = $('#card-input');
  const suggestEl = $('#card-suggest');
  const skipBtn = $('#card-skip');
  const nextBtn = $('#card-next');
  const overrideBtn = $('#card-override');
  const actions = body.querySelector('.card-actions');
  const prompt = $('#prompt');
  const promptLabel = $('#prompt-label');
  const promptName = $('#prompt-name');
  const promptFlagBox = $('#prompt-flag-box');
  const promptFlag = $('#prompt-flag');
  const promptSlot = $('#prompt-slot');
  // Wide screens ask over the map, where the eye already is. On narrow ones
  // the card is a sheet over the bottom of the map, and the question and its
  // answers go in it, under the thumb, leaving the map above clear.
  const narrow = matchMedia('(max-width: 719px)');
  const promptHome = prompt.parentElement;
  const promptNext = prompt.nextSibling;
  // Narrow too: the progress bar joins the header row (one row, not two),
  // and "I was right" sits up by the verdict, so the foot of the card only
  // ever holds the answer and Next.
  const head = card.querySelector('.panel-head');
  const progressRow = card.querySelector('.progress-row');
  const exitBtn = $('#card-exit');
  const cardTop = body.querySelector('.card-top');
  function placePrompt() {
    if (narrow.matches) {
      body.insertBefore(prompt, flagBox);
      head.insertBefore(progressRow, exitBtn);
      cardTop.insertBefore(overrideBtn, pips);
    } else {
      promptHome.insertBefore(prompt, promptNext);
      head.after(progressRow);
      actions.insertBefore(overrideBtn, nextBtn);
    }
  }
  narrow.addEventListener('change', placePrompt);
  placePrompt();

  // Narrow, the card is a sheet that pulls down to a peek, leaving the map
  // to look round. The peek keeps the header and the question; for a place
  // to find, its name too.
  const grab = $('#card-grab');
  const safeProbe = Object.assign(document.createElement('div'), {
    style: 'position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-bottom,0px)',
  });
  document.body.append(safeProbe);
  function peekHeight() {
    const key = !prompt.hidden && !promptName.hidden && prompt.parentElement === body ? promptName : cardTop;
    const top = card.getBoundingClientRect().top;
    return key.getBoundingClientRect().bottom - top + 14 + safeProbe.offsetHeight;
  }
  // Whether the person put it down, so the next place to find keeps it down
  // (a question answered on the card brings it back up).
  let wantDown = false;
  const sheet = bottomSheet(card, {
    enabled: () => narrow.matches && !card.hidden && !body.hidden,
    peek: peekHeight,
    onUser: (down) => (wantDown = down),
  });
  const syncGrab = () => {
    grab.setAttribute('aria-expanded', String(!sheet.down));
    grab.setAttribute('aria-label', sheet.down ? 'Show the card' : 'Hide the card');
  };
  new MutationObserver(syncGrab).observe(card, { attributes: true, attributeFilter: ['data-offset'] });
  grab.addEventListener('click', () => sheet.settle(!sheet.down, { user: true }));
  narrow.addEventListener('change', () => sheet.settle(false, { animate: false }));
  // A question asked on the map can stay down; one answered on the card
  // can't.
  const onMap = (mode) => mode === 'find' || mode === 'find-hard';
  function placeSheet() {
    sheet.settle(wantDown && q && !q.answered && onMap(q.mode));
  }
  // Every place, for finding one anywhere, and every place on a continent.
  const everywhere = new Set(places.map((p) => p.name));
  function continentOf(name) {
    const c = byName.get(name)?.continent;
    return new Set([name, ...pool().filter((p) => p.continent === c).map((p) => p.name)]);
  }
  const end = $('#card-end');

  // { session, names, only, skills, title, t0 }, and the card being asked:
  // { card, answered, typing }
  let s = null;
  let q = null;
  let flyTimer = 0;
  let swapping = 0; // bumped on every card change, so a stale fade gives up

  async function start() {
    const names = selection();
    if (!names.length) return;
    const sk = skills();
    if (sk.some((k) => k !== 'map')) await flagsReady.catch(() => {});
    const scope = scopeOfPicked();
    s = {
      session: createSession(cardsFor(names, sk, scope)),
      scope,
      names,
      only: new Set(names),
      skills: sk,
      title: selectionTitle(),
      t0: performance.now(),
      streak: 0,
    };
    q = null;
    swapSide();
    home.hidden = true;
    card.hidden = false;
    end.hidden = true;
    body.hidden = false;
    onStart();
    if (!picked().includes('world')) map.lookAt(names);
    show(false);
  }

  // Back to the home screen (or, `away`, out of Learn altogether).
  // Whether a naming question left the map zoomed in close.
  let closeUp = false;

  function stop({ away = false } = {}) {
    cancelAuto();
    if (!s) return;
    clearTimeout(flyTimer);
    swapping++;
    s = null;
    q = null;
    if (!away) swapSide();
    sheet.settle(false, { animate: false });
    wantDown = false;
    card.hidden = true;
    prompt.hidden = true;
    placeAnswers(false);
    home.hidden = away;
    map.clearSelection();
    if (closeUp) map.zoomOut();
    closeUp = false;
    onEnd();
    if (!away) renderHome();
  }

  // What the map shows during a quiz: the decks, all one color (how well
  // you know each would narrow down where to look); clickable only for a map
  // question.
  function quiz(more = {}) {
    const finding = q?.mode === 'find' || q?.mode === 'find-hard';
    const clickable = finding && !q.answered;
    // Finding it within its continent, or anywhere: more in play than the
    // deck, so the deck is no clue.
    const only = q?.mode === 'find-hard' ? everywhere : q?.mode === 'find' ? continentOf(q.card.name) : s.only;
    map.setQuiz({ only, ...(clickable ? { onPick: answerMap } : {}), ...more });
  }

  function setTop() {
    deckLabel.textContent = `${s.title} · ${s.skills.map((k) => SKILLS[k].short).join(' + ')}`;
    const { done, size, review } = s.session;
    count.textContent = `${done} / ${size} ${review ? 'reviewed' : 'mastered'}`;
    meter.style.width = `${100 * s.session.score}%`;
  }

  // The card's bars, in its level's color. Bars gained or lost pulse; a new
  // level pulses them all.
  function renderPips(p, was) {
    const tier = tierOf(p);
    const bars = barsOf(p);
    const kids = pips.children.length === BARS ? [...pips.children] : Array.from({ length: BARS }, () => el('i'));
    const sameTier = was != null && tierOf(was) === tier;
    const b0 = sameTier ? barsOf(was) : 0;
    kids.forEach((i, n) => {
      i.className = n < bars ? 'on' : '';
      if (was == null || was === p) return;
      if (!sameTier) i.classList.add(p > was ? 'up' : 'down');
      else if (n >= Math.min(b0, bars) && n < Math.max(b0, bars)) i.classList.add(bars > b0 ? 'up' : 'down');
    });
    if (pips.children.length !== BARS) pips.replaceChildren(...kids);
    pips.dataset.level = tier;
    pips.title = `Level ${tier} of ${LEVELS} · ${bars} of ${BARS} bars`;
  }

  function setFlag(name) {
    const facts = info[name];
    const url = facts && flagUrl(facts.flag);
    flagBox.style.setProperty('--r', facts?.ratio ?? 1.5);
    if (url) flag.src = url;
    else flag.removeAttribute('src');
  }

  // Once answered: the official name and the facts, as Explore shows them.
  function renderFacts(name) {
    const say = sayFor(name);
    sayEl.hidden = !say;
    sayText.textContent = say?.shown ?? '';
    for (const b of sayBtns) {
      b.dataset.url = say?.url ?? '';
      b.hidden = !say;
      b.setAttribute('aria-label', `Say ${name}`);
    }
    const official = info[name]?.official;
    officialEl.hidden = !official || official === name;
    officialEl.textContent = official ?? '';
    factsEl.replaceChildren(...factsOf(name));
  }
  // The answer in one line (narrow screens): flag, name, capital.
  const answerStrip = $('#card-answer');
  // How to say it: in the card under the name, and in the strip (narrow).
  const sayBtns = [sayEl, answerStrip].map((e) => e.querySelector('.say-btn'));
  for (const b of sayBtns)
    b.addEventListener('click', (e) => {
      play(b.dataset.url);
      // Clicked, not keyed: space still means Next.
      if (e.detail) nextBtn.focus({ preventScroll: true });
    });
  function renderStrip(name) {
    const facts = info[name];
    const img = answerStrip.querySelector('img');
    const url = facts && flagUrl(facts.flag);
    img.hidden = !url;
    if (url) img.src = url;
    img.style.setProperty('--r', facts?.ratio ?? 1.5);
    answerStrip.querySelector('b').textContent = name;
    const capital = facts?.capital?.join(', ');
    answerStrip.querySelector('small').textContent = capital ? `Capital: ${capital}` : (byName.get(name)?.region ?? '');
    answerStrip.hidden = false;
  }
  function clearFacts() {
    sayEl.hidden = true;
    officialEl.hidden = true;
    factsEl.replaceChildren();
  }

  // Places that could stand in for `name` as wrong answers: from its region
  // first, then its continent, then anywhere, never one with the same flag.
  function distractors(name, n) {
    const me = byName.get(name);
    const key = flagKey(name);
    const ok = pool().filter((p) => p.name !== name && flagKey(p.name) !== key && info[p.name]);
    const region = shuffle(ok.filter((p) => p.region && p.region === me?.region));
    const continent = shuffle(ok.filter((p) => p.continent === me?.continent && p.region !== me?.region));
    const rest = shuffle(ok.filter((p) => p.continent !== me?.continent));
    const k = Math.ceil((n * 2) / 3);
    return [...region.slice(0, k), ...continent, ...region.slice(k), ...rest].slice(0, n).map((p) => p.name);
  }

  // Places whose flags look most like `name`'s, as wrong answers, or null
  // if the flags haven't been compared yet. Each flag is drawn tiny once,
  // and compared pixel by pixel.
  const flagPixels = new Map();
  flagsReady
    .then(async () => {
      const W = 16;
      const H = 10;
      const ctx = Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('2d', {
        willReadFrequently: true,
      });
      // One flag at a time, in idle moments, so it never holds up a frame.
      const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 500 }) : setTimeout(r, 16)));
      for (const p of places) {
        const url = info[p.name] && flagUrl(info[p.name].flag);
        if (!url) continue;
        await idle();
        const img = new Image();
        img.src = url;
        try {
          await img.decode();
        } catch {
          continue;
        }
        ctx.clearRect(0, 0, W, H);
        ctx.drawImage(img, 0, 0, W, H);
        flagPixels.set(p.name, ctx.getImageData(0, 0, W, H).data);
      }
    })
    .catch(() => {});
  function lookAlikes(name, n) {
    const me = flagPixels.get(name);
    if (!me) return null;
    const key = flagKey(name);
    const diff = (a) => {
      let d = 0;
      for (let i = 0; i < a.length; i += 4) {
        d += (a[i] - me[i]) ** 2 + (a[i + 1] - me[i + 1]) ** 2 + (a[i + 2] - me[i + 2]) ** 2;
      }
      return d;
    };
    const near = pool()
      .filter((p) => p.name !== name && flagKey(p.name) !== key && flagPixels.has(p.name))
      .map((p) => [p.name, diff(flagPixels.get(p.name))])
      .sort((a, b) => a[1] - b[1]);
    if (near.length < n) return null;
    // A few more than needed, so it isn't always the same ones.
    return shuffle(near.slice(0, n + 2)).slice(0, n).map(([o]) => o);
  }

  // Moves on to the next card: the old one fades out, the new one in.
  async function show(fade = true) {
    clearTimeout(flyTimer);
    cancelAuto();
    const token = ++swapping;
    const c = s.session.next();
    if (fade && !reduced()) {
      const outs = [body, ...(prompt.hidden ? [] : [prompt])].map(
        (e) => e.animate({ opacity: [1, 0] }, { duration: OUT_MS, easing: 'ease-in', fill: 'forwards' }).finished,
      );
      await Promise.all(outs);
      if (token !== swapping || !s) return;
    }
    if (!c) return finish();
    render(c);
    for (const e of [body, prompt]) {
      e.getAnimations().forEach((a) => a.cancel());
      if (!reduced() && !e.hidden) {
        e.animate({ opacity: [0, 1], translate: ['0 6px', '0 0'] }, { duration: IN_MS, easing: EASE_OUT });
      }
    }
  }

  // The choices and the typing box sit in the card, or, for a map question,
  // in the prompt over the map.
  function placeAnswers(inPrompt = true) {
    if (inPrompt) promptSlot.append(choicesEl, typed);
    else body.insertBefore(typed, officialEl), body.insertBefore(choicesEl, typed);
  }

  function nameChoices(name, alike = false) {
    choicesEl.className = 'choices names';
    const others = (alike && lookAlikes(name, CHOICES - 1)) || distractors(name, CHOICES - 1);
    choicesEl.replaceChildren(
      ...shuffle([name, ...others]).map((o, i) => {
        const b = el('button', { type: 'button' }, el('kbd', {}, String(i + 1)), el('span', {}, o));
        b.dataset.option = o;
        return b;
      }),
    );
    choicesEl.hidden = false;
  }

  function typeBox() {
    typedInput.placeholder = `Type a ${one()}`;
    typed.hidden = false;
    typedInput.value = '';
    typedInput.disabled = false;
    typedInput.focus({ preventScroll: true });
  }

  function render(c) {
    const { skill, name } = c;
    const level = progress.level(skill, name, c.scope);
    const mode = modeOf(skill, level);
    const typing = mode === 'type' || mode === 'name-type';
    const exact = typing && exactAt(skill, level);
    q = { card: c, mode, exact, answered: false, typing };
    setTop();
    end.hidden = true;
    body.hidden = false;
    body.dataset.state = 'ask';
    body.dataset.skill = skill;
    body.dataset.mode = mode;
    map.clearSelection();
    renderPips(level);
    choicesEl.replaceChildren();
    choicesEl.hidden = true;
    typed.hidden = true;
    suggestEl.replaceChildren();
    sub.replaceChildren();
    clearFacts();
    answerStrip.hidden = true;
    nameEl.classList.remove('veiled');
    prompt.dataset.state = 'ask';
    prompt.hidden = false;
    promptFlagBox.hidden = true;
    placeAnswers();

    if (mode === 'find' || mode === 'find-hard') {
      const hard = mode === 'find-hard';
      const continent = byName.get(name)?.continent;
      // Narrow, the card's top line is the prompt's label (it has none).
      verdict.textContent = narrow.matches ? (hard ? 'Find it anywhere' : `Find it in ${continent}`) : 'Find it';
      nameEl.textContent = name;
      sub.textContent = hard ? 'Anywhere in the world' : `Somewhere in ${continent}`;
      promptLabel.textContent = hard ? 'Find it on the map' : `Find it in ${continent}`;
      promptName.textContent = name;
      promptName.hidden = false;
      // The flag's space is kept, empty until the answer.
      flagBox.classList.add('veiled');
      setFlag(name);
    } else if (mode === 'name' || mode === 'name-type') {
      verdict.textContent = `Name this ${one()}`;
      nameEl.textContent = name;
      nameEl.classList.add('veiled');
      sub.textContent = '';
      promptLabel.textContent = `What ${one()} is this?`;
      promptName.hidden = true;
      flagBox.classList.add('veiled');
      setFlag(name);
      if (mode === 'name') nameChoices(name);
      else typeBox();
    } else if (mode !== 'pick') {
      verdict.textContent = 'Whose flag is this?';
      nameEl.textContent = name;
      nameEl.classList.add('veiled');
      promptLabel.textContent = 'Whose flag is this?';
      promptName.hidden = true;
      // The flag is asked in the prompt; the card's shows with the answer.
      const facts = info[name];
      promptFlagBox.style.setProperty('--r', facts?.ratio ?? 1.5);
      promptFlag.src = (facts && flagUrl(facts.flag)) ?? '';
      promptFlagBox.hidden = false;
      flagBox.classList.add('veiled');
      setFlag(name);
      if (q.typing) typeBox();
      else nameChoices(name, mode === 'choice-alike');
    } else {
      verdict.textContent = 'Pick the flag';
      nameEl.textContent = name;
      promptLabel.textContent = 'Pick the flag of';
      promptName.textContent = name;
      promptName.hidden = false;
      flagBox.classList.add('veiled');
      setFlag(name);
      choicesEl.className = 'choices flags';
      choicesEl.replaceChildren(
        ...shuffle([name, ...distractors(name, CHOICES - 1)]).map((o, i) => {
          const facts = info[o];
          const b = el(
            'button',
            { type: 'button', ariaLabel: `Option ${i + 1}` },
            el('img', { src: flagUrl(facts.flag) ?? '', alt: '', style: `--r:${facts.ratio}` }),
            el('kbd', {}, String(i + 1)),
            // Named once it's answered, so the wrong ones teach too. The
            // space is there from the start, so nothing moves.
            el('span', { className: 'flag-name' }),
          );
          b.dataset.option = o;
          return b;
        }),
      );
      choicesEl.hidden = false;
    }
    quiz();
    placeSheet();
    // Finding a place: the map pulls back to show everywhere it could be,
    // the continent or the whole world.
    if (mode === 'find') {
      map.lookAt(continentOf(name), { fit: true });
      closeUp = true;
    } else if (mode === 'find-hard') {
      map.zoomOut();
      closeUp = false;
    }
    // Naming a place: it's lit up, and the map swings round and zooms in on
    // it, so tiny places are clear.
    if (mode === 'name' || mode === 'name-type') {
      map.selectByName(name, { focus: false });
      map.flyToName(name, { close: true });
      closeUp = true;
    }
  }

  // ---------- answers ----------

  function answerMap(pickedName) {
    if (q && !q.answered && (q.mode === 'find' || q.mode === 'find-hard')) answer(pickedName);
  }

  // `pickedName` is the place answered, or null for "I don't know".
  function answer(pickedName) {
    if (!s || !q || q.answered) return;
    const { skill, name } = q.card;
    const naming = q.mode === 'name' || q.mode === 'name-type';
    // Two places with one flag: either name is right.
    const right =
      pickedName != null && (pickedName === name || (skill !== 'map' && flagKey(pickedName) === flagKey(name)));
    q.answered = true;
    const was = progress.level(skill, name, s.scope);
    q.was = was;
    // A wrong place answered loses a bar too.
    const other =
      !right && pickedName && pickedName !== name && byName.has(pickedName)
        ? { skill, name: pickedName, scope: s.scope }
        : null;
    const now = s.session.answer(right, { other, unknown: pickedName == null });
    q.streak = s.streak;
    s.streak = right ? s.streak + 1 : 0;
    setTop();
    renderPips(now, was);

    body.dataset.state = right ? 'right' : 'wrong';
    prompt.dataset.state = right ? 'right' : 'wrong';
    verdict.textContent = right
      ? now >= MAX
        ? 'Mastered!'
        : tierOf(now) > tierOf(was)
          ? `Level ${tierOf(now)}!`
          : 'Correct'
      : pickedName
        ? skill === 'map' && !naming
          ? `No, that's ${pickedName}`
          : `You said ${pickedName}`
        : 'Here it is';
    promptLabel.textContent = verdict.textContent;
    // Naming it: the answer never shows in the prompt, which keeps its size
    // (the card beside it has the name).
    promptName.textContent = name;
    promptName.hidden = naming || (skill === 'flag' && q.mode !== 'pick');
    nameEl.classList.remove('veiled');
    flagBox.classList.remove('veiled');
    renderFacts(name);
    renderStrip(name);

    for (const b of choicesEl.querySelectorAll('button[data-option]')) {
      b.disabled = true;
      const o = b.dataset.option;
      if (o === name || (skill !== 'map' && flagKey(o) === flagKey(name))) b.classList.add('right');
      else if (o === pickedName) b.classList.add('wrong');
      const label = b.querySelector('.flag-name');
      if (label) label.textContent = o;
    }
    typedInput.disabled = true;
    suggestEl.replaceChildren();
    // Answered on the map with the card down: up it comes, with the answer
    // and the way on.
    if (sheet.down) sheet.settle(false);

    // "I don't know" is honest, not a mistake: no cross for it.
    if (right || pickedName != null) burst(right, now >= MAX && was < MAX, undefined, levelUpText(was, now));

    // On the map: the answer lit up straight away, and a wrong pick marked.
    // Then, once the card has settled, a gentle move to it (not when you're
    // already looking right at it).
    const wrongPick = !right && pickedName && byName.has(pickedName) ? pickedName : null;
    quiz({ wrong: wrongPick });
    map.selectByName(name, { focus: false });
    if (skill === 'flag') {
      // Flags: straight to it, zoomed in, below the prompt.
      const below = innerWidth >= 720 && !prompt.hidden ? prompt.getBoundingClientRect().bottom / 2 : 0;
      map.flyToName(name, { close: true, below, fast: true });
      closeUp = true;
    } else if (!naming && !right) flyTimer = setTimeout(() => s && map.flyToName(name), FLY_DELAY);
    nextBtn.focus({ preventScroll: true });
    if (right) startAuto();
  }

  // A right answer moves on by itself after a moment (the Next button fills
  // up as it counts down), unless that's turned off. A miss always waits.
  const AUTO_MS = 1500;
  let autoTimer = 0;
  function startAuto() {
    cancelAuto();
    if (!settings.get('autoNext')) return;
    nextBtn.style.setProperty('--auto', `${AUTO_MS}ms`);
    void nextBtn.offsetWidth;
    nextBtn.classList.add('counting');
    autoTimer = setTimeout(next, AUTO_MS);
  }
  function cancelAuto() {
    clearTimeout(autoTimer);
    nextBtn.classList.remove('counting');
  }

  // ---------- right or wrong, at a glance ----------

  // Where the eye is: where you just clicked, or else the prompt or the card.
  let lastPointer = { x: 0, y: 0, t: -1e9, mouse: false };
  document.addEventListener(
    'pointerdown',
    (e) => (lastPointer = { x: e.clientX, y: e.clientY, t: performance.now(), mouse: e.pointerType === 'mouse' }),
    true,
  );

  // After a mouse click, the pointer hides so it doesn't sit on the popup:
  // back as soon as the mouse moves, or when the popup goes.
  function hideCursor(ms) {
    const root = document.documentElement;
    root.classList.add('no-cursor');
    const { x, y } = lastPointer;
    const show = () => {
      clearTimeout(timer);
      root.classList.remove('no-cursor');
      document.removeEventListener('pointermove', onMove, true);
    };
    // Only a real move: the page changing under a still mouse fires one too.
    const onMove = (e) => {
      if (Math.abs(e.clientX - x) + Math.abs(e.clientY - y) > 2) show();
    };
    const timer = setTimeout(show, ms);
    document.addEventListener('pointermove', onMove, true);
  }
  function focusPoint() {
    // A mouse click: right there. A finger is no place for it (it covers
    // what was tapped), so on a touch screen it has a home of its own.
    if (lastPointer.mouse && performance.now() - lastPointer.t < 800) return lastPointer;
    // Narrow: perched on the top edge of the card, centered, clear of both
    // the answers and the place on the map.
    if (narrow.matches && !card.hidden) {
      const r = card.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top - 6, above: true };
    }
    // Beside the prompt rather than on it, so the answer it reveals shows.
    if (!prompt.hidden && !narrow.matches) {
      const r = prompt.getBoundingClientRect();
      return { x: Math.min(r.right + 44, innerWidth - 44), y: r.top + r.height / 2 };
    }
    const r = nameEl.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  const levelUpText = (was, now) => (now < MAX && tierOf(now) > tierOf(was) ? `Level ${tierOf(now)}` : undefined);

  const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
  const CROSS = 'M7 7l10 10M17 7L7 17';
  // A check that pops with a spray of confetti, or a cross that shakes its
  // head; gone again in under a second. Mastering a card makes a bigger one.
  function burst(right, mastered, { x, y, above = false } = focusPoint(), text) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', right ? CHECK : CROSS);
    path.setAttribute('pathLength', '30');
    svg.append(path);
    const label = text ?? (mastered ? 'Mastered!' : right && s?.streak >= 3 ? `${s.streak} in a row` : '');
    const root = el(
      'div',
      { className: `burst ${right ? 'right' : 'wrong'}${mastered ? ' big' : ''}${above ? ' above' : ''}`, ariaHidden: 'true' },
      el('span', { className: 'badge' }, svg),
      label && el('span', { className: 'txt' }, label),
    );
    root.style.setProperty('--x', `${x}px`);
    root.style.setProperty('--y', `${y}px`);
    if (right && !reduced()) {
      const n = mastered ? 22 : 12;
      const colors = ['var(--accent)', '#facc15', '#9fc4e3', '#eba593', '#c5b3e6'];
      for (let i = 0; i < n; i++) {
        const angle = (i / n) * 2 * Math.PI + Math.random() * 0.5;
        const dist = (mastered ? 80 : 50) + Math.random() * (mastered ? 60 : 30);
        const p = el('i', { className: 'p' });
        p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
        p.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
        p.style.setProperty('--r', `${Math.random() * 540 - 270}deg`);
        p.style.setProperty('--c', colors[i % colors.length]);
        root.append(p);
      }
    }
    document.body.append(root);
    const life = mastered ? 1400 : 1000;
    setTimeout(() => root.remove(), life);
    if (lastPointer.mouse && performance.now() - lastPointer.t < 800) hideCursor(life);
  }

  // The whole deck mastered: confetti over the map.
  function celebrate(title) {
    if (reduced()) return;
    const map0 = document.querySelector('#map').getBoundingClientRect();
    const side = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--side')) || 0;
    const x = side + (map0.width - side) / 2;
    burst(true, true, { x, y: map0.height * 0.42 }, title);
    for (let i = 0; i < 4; i++) {
      setTimeout(
        () => burst(true, true, { x: x + (Math.random() - 0.5) * 360, y: map0.height * (0.3 + Math.random() * 0.3) }, ''),
        180 + i * 160,
      );
    }
  }

  function next() {
    if (s && q?.answered) show();
  }

  choicesEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-option]');
    if (b && !b.disabled) answer(b.dataset.option);
  });

  // Typing: suggestions from every place (so they never narrow it down to
  // the deck), arrow keys to move through them.
  let sel = -1;
  function renderSuggest() {
    // The top level gives no suggestions: it has to be known in full.
    const list = q?.exact ? [] : matcher.suggest(typedInput.value);
    sel = Math.min(sel, list.length - 1);
    suggestEl.replaceChildren(
      ...list.map((n, i) => {
        const li = el('li', { textContent: n, role: 'option' });
        li.dataset.name = n;
        li.setAttribute('aria-selected', String(i === sel));
        return li;
      }),
    );
  }
  typedInput.addEventListener('input', () => {
    sel = -1;
    renderSuggest();
  });
  typedInput.addEventListener('keydown', (e) => {
    const items = suggestEl.children;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      if (!n) return;
      // Wraps round through "none selected" (-1), back to what was typed.
      sel = e.key === 'ArrowDown' ? (sel + 1 >= n ? -1 : sel + 1) : sel - 1 < -1 ? n - 1 : sel - 1;
      renderSuggest();
    } else if (e.key === 'Tab' && items.length && typedInput.value) {
      e.preventDefault();
      typedInput.value = items[Math.max(0, sel)].dataset.name;
      sel = -1;
      renderSuggest();
    }
  });
  suggestEl.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('li[data-name]');
    if (!li) return;
    e.preventDefault();
    typedInput.value = li.dataset.name;
    sel = -1;
    submitTyped();
  });
  typed.addEventListener('submit', (e) => {
    e.preventDefault();
    submitTyped();
  });
  function submitTyped() {
    if (!q || q.answered) return;
    const items = suggestEl.children;
    const text = sel >= 0 && items[sel] ? items[sel].dataset.name : typedInput.value;
    if (!text.trim()) return;
    const got = q.exact ? matcher.exact(text) : matcher.resolve(text, q.card.name);
    // Half a name with suggestions up: point at the first rather than mark
    // it wrong. Enter again takes it.
    if (!got && sel < 0 && items.length) {
      sel = 0;
      return renderSuggest();
    }
    typedInput.value = got ?? text.trim();
    answer(got ?? text.trim());
  }

  skipBtn.addEventListener('click', () => answer(null));

  // Marked wrong but it wasn't (a slip, a typo): count it as right.
  overrideBtn.addEventListener('click', () => {
    if (!s || !q?.answered || body.dataset.state !== 'wrong') return;
    const now = s.session.override();
    if (now == null) return;
    const { name } = q.card;
    setTop();
    renderPips(now, q.was);
    body.dataset.state = 'right';
    prompt.dataset.state = 'right';
    verdict.textContent = now >= MAX ? 'Mastered!' : 'Counted as right';
    promptLabel.textContent = verdict.textContent;
    // No check pops up for it: the answer was already shown.
    s.streak = q.streak + 1;
    for (const b of choicesEl.querySelectorAll('button.wrong')) b.classList.remove('wrong');
    quiz();
    map.selectByName(name, { focus: false });
    nextBtn.focus({ preventScroll: true });
    startAuto();
  });
  nextBtn.addEventListener('click', next);
  // Everything answered is saved as it goes, so exit goes straight back.
  $('#card-exit').addEventListener('click', () => stop());


  // ---------- the end ----------

  function finish() {
    clearTimeout(flyTimer);
    swapping++;
    q = null;
    body.hidden = true;
    prompt.hidden = true;
    placeAnswers(false);
    sheet.settle(false);
    end.hidden = false;
    map.clearSelection();
    quiz();
    setTop();
    const r = s.session.results;
    const mins = Math.max(1, Math.round((performance.now() - s.t0) / 60000));
    const answered = r.right + r.wrong;
    const t = tally(s.names, s.skills, s.scope);

    const won = `${s.title} mastered`;
    $('#end-title').textContent = won;
    setTimeout(() => celebrate(won), 200);
    $('#end-text').textContent = `${t.total} cards in ${mins} min`;
    $('#end-stats').replaceChildren(
      el('div', {}, el('b', {}, answered ? `${Math.round((100 * r.right) / answered)}%` : '–'), el('span', {}, 'accuracy')),
      el('div', {}, el('b', {}, String(answered)), el('span', {}, 'answers')),
      el('div', {}, el('b', {}, String(r.wrong)), el('span', {}, r.wrong === 1 ? 'miss' : 'misses')),
    );

    const tricky = [...r.missedNames].sort((a, b) => b[1] - a[1]).slice(0, 8);
    const list = $('#end-tricky');
    $('#end-tricky-head').hidden = !tricky.length;
    list.replaceChildren(
      ...tricky.map(([name, n]) => {
        const facts = info[name];
        const url = facts && flagUrl(facts.flag);
        return el(
          'li',
          {},
          url ? el('img', { src: url, alt: '', style: `--r:${facts.ratio}` }) : el('span', { className: 'noflag' }),
          el('span', { className: 'tricky-name' }, name),
          el('span', { className: 'tricky-n' }, `×${n}`),
        );
      }),
    );
    $('#end-again').textContent = 'Again';
    $('#end-done').focus({ preventScroll: true });
    if (!reduced()) {
      end.animate({ opacity: [0, 1], transform: ['translateY(6px)', 'none'] }, { duration: IN_MS, easing: EASE_OUT });
    }
  }

  $('#end-done').addEventListener('click', stop);
  $('#end-again').addEventListener('click', () => {
    stop();
    start();
  });

  // ---------- keys ----------

  document.addEventListener('keydown', (e) => {
    if (!s || e.metaKey || e.ctrlKey || e.altKey) return;
    const inInput = e.target.closest?.('input, textarea');
    if (!end.hidden) {
      if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest?.('button')) {
        e.preventDefault();
        $('#end-done').click();
      }
      return;
    }
    // Once answered, space or Enter goes on (the input is disabled by then).
    if (q?.answered && (e.key === ' ' || e.key === 'Enter')) {
      if (e.target.closest?.('button:not(#card-next)')) return;
      e.preventDefault();
      next();
    } else if (inInput) {
      return;
    } else if (q && !q.answered && /^[1-4]$/.test(e.key)) {
      const b = choicesEl.querySelectorAll('button[data-option]')[+e.key - 1];
      if (b) answer(b.dataset.option);
    }
  });

  return {
    active: () => !!s,
    stop,
    // The home screen came into view. `initial`: the page starting up on it.
    show({ initial = false } = {}) {
      home.hidden = !!s;
      card.hidden = !s;
      lastLook = '';
      lookNow = initial;
      if (!s) renderHome();
      lookNow = false;
    },
    hide() {
      stop({ away: true });
      home.hidden = true;
      card.hidden = true;
      map.setQuiz(null);
    },
  };
}
