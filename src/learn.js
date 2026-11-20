import { CONTINENTS } from './regions.js';
import { settings } from './settings.js';

// Learn mode: a deck per continent and then the whole world. Each card names
// a country and you find it on the map, where only the deck's countries can
// be clicked: a click on it is right, a click on any other (or "I don't
// know") is wrong. The deck starts grey and each country takes the accent
// colour once you've got it right. Once every card has been seen,
// the ones you got wrong come back, shuffled, round after round until none
// are left.

const WORLD = 'World';
// How long a right answer stays up before the next card.
const RIGHT_MS = 2000;
const $ = (sel) => document.querySelector(sel);

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// `countries` are the countries proper (no territories or disputed areas),
// each with its continent. onStart/onEnd let the page get out of the way.
export function createLearn({ map, countries, info, flagUrl, onStart, onEnd }) {
  const deckList = $('#decks');
  const card = $('#card');
  const deckLabel = $('#card-deck');
  const count = $('#card-count');
  const meter = $('#card-meter');
  const body = $('#card-body');
  const flagBox = $('#card-flag-box');
  const flag = $('#card-flag');
  const verdict = $('#card-verdict');
  const nameEl = $('#card-name');
  const sub = $('#card-sub');
  const skipBtn = $('#card-skip');
  const nextBtn = $('#card-next');
  const end = $('#card-end');
  const endTitle = $('#end-title');
  const endText = $('#end-text');
  const endBtn = $('#end-btn');

  const decks = [
    ...CONTINENTS.map((k) => ({ key: k, title: k, names: countries.filter((c) => c.continent === k).map((c) => c.name) })),
    { key: WORLD, title: 'The whole world', names: countries.map((c) => c.name) },
  ];

  const learned = () => settings.get('learned') ?? [];
  const worldOpen = () => CONTINENTS.every((k) => learned().includes(k));

  // ---------- deck list ----------

  function renderDecks() {
    const done = learned();
    deckList.replaceChildren(
      ...decks.map((d) => {
        const final = d.key === WORLD;
        const locked = final && !worldOpen();
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.dataset.deck = d.key;
        b.className = final ? 'final' : '';
        b.disabled = locked;
        const meta = locked
          ? 'Learn all six continents to unlock'
          : `${d.names.length} countries${final ? ' · final challenge' : ''}`;
        b.append(
          Object.assign(document.createElement('span'), { className: 'deck-title', textContent: d.title }),
          Object.assign(document.createElement('span'), { className: 'deck-meta', textContent: meta }),
          Object.assign(document.createElement('span'), {
            className: 'deck-state',
            textContent: locked ? 'locked' : done.includes(d.key) ? 'learned' : '',
          }),
        );
        li.append(b);
        return li;
      }),
    );
    $('#learn-count').textContent = `${CONTINENTS.filter((k) => done.includes(k)).length} of 6`;
  }

  deckList.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-deck]');
    if (b && !b.disabled) start(decks.find((d) => d.key === b.dataset.deck));
  });

  // ---------- session ----------

  // { deck, queue, i, round, missed, known, answered }
  let s = null;
  let timer = 0;

  function start(deck) {
    s = {
      deck,
      only: new Set(deck.names),
      queue: shuffle(deck.names),
      i: 0,
      round: 1,
      missed: [],
      known: new Set(),
      answered: false,
    };
    onStart();
    card.hidden = false;
    // Swing round to the continent, so the search starts in the right place.
    if (deck.key !== WORLD) map.lookAt(deck.names);
    show();
  }

  function stop() {
    if (!s) return;
    clearTimeout(timer);
    s = null;
    card.hidden = true;
    onEnd();
  }

  // What the map shows and lets you click.
  const quiz = (more) => map.setQuiz({ only: s.only, known: s.known, onPick: null, ...more });

  function setText() {
    deckLabel.textContent = `${s.deck.key} · Round ${s.round}`;
    count.textContent = `${Math.min(s.i + 1, s.queue.length)} / ${s.queue.length}`;
    meter.style.width = `${(100 * s.known.size) / s.deck.names.length}%`;
  }

  // Asks for the current card. The map stays where it is: moving it would
  // give the answer away.
  function show() {
    const name = s.queue[s.i];
    s.answered = false;
    setText();
    end.hidden = true;
    body.hidden = false;
    body.dataset.state = 'ask';
    verdict.textContent = 'Find';
    nameEl.textContent = name;
    sub.textContent = 'Click it on the map';
    flagBox.hidden = true;
    map.clearSelection();
    quiz({ onPick: answer });
    // Ready for when the answer shows.
    const facts = info[name];
    if (facts) flagUrl(facts.flag);

    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      body.animate(
        { opacity: [0, 1], transform: ['translateX(16px)', 'none'] },
        { duration: 220, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' },
      );
    }
  }

  // `picked` is the place clicked, or null for "I don't know".
  function answer(picked) {
    if (!s || s.answered) return;
    s.answered = true;
    const name = s.queue[s.i];
    const right = picked === name;
    if (right) s.known.add(name);
    else s.missed.push(name);
    setText();

    body.dataset.state = right ? 'right' : 'wrong';
    verdict.textContent = right ? 'Correct' : picked ? `No, that's ${picked}` : 'Here it is';
    const facts = info[name];
    sub.textContent = '';
    const url = facts && flagUrl(facts.flag);
    flagBox.hidden = !url;
    if (url) {
      flagBox.style.setProperty('--r', facts.ratio);
      flag.src = url;
      flag.alt = `Flag of ${name}`;
    }

    // Right: it lights up where you clicked. Wrong: your pick is marked and
    // the map flies to where it really is.
    quiz({ wrong: right ? null : picked });
    map.selectByName(name, { focus: !right });
    if (right) timer = setTimeout(next, RIGHT_MS);
    else nextBtn.focus({ preventScroll: true });
  }

  function next() {
    clearTimeout(timer);
    if (!s || !s.answered) return;
    s.i++;
    if (s.i < s.queue.length) show();
    else roundOver();
  }

  function roundOver() {
    setText();
    body.hidden = true;
    end.hidden = false;
    map.clearSelection();
    quiz();
    const total = s.queue.length;
    const left = s.missed.length;
    if (left) {
      endTitle.textContent = `Round ${s.round} done`;
      endText.textContent = `You got ${total - left} of ${total}. The ${left === 1 ? 'one' : left} you missed ${left === 1 ? 'comes' : 'come'} back next, shuffled.`;
      endBtn.textContent = 'Next round';
      endBtn.onclick = nextRound;
    } else {
      const wasOpen = worldOpen();
      if (!learned().includes(s.deck.key)) settings.set('learned', [...learned(), s.deck.key]);
      renderDecks();
      const n = s.deck.names.length;
      endTitle.textContent = s.deck.key === WORLD ? 'You know the whole world' : `${s.deck.key} learned`;
      endText.textContent =
        `All ${n} countries, in ${s.round} ${s.round === 1 ? 'round' : 'rounds'}.` +
        (!wasOpen && worldOpen() ? ' The whole world is now unlocked.' : '');
      endBtn.textContent = 'Done';
      endBtn.onclick = stop;
    }
    endBtn.focus({ preventScroll: true });
  }

  function nextRound() {
    // Shuffled again; if it can be helped, not starting on the card just seen.
    const queue = shuffle(s.missed);
    if (queue.length > 1 && queue[0] === s.queue[s.queue.length - 1]) queue.push(queue.shift());
    Object.assign(s, { queue, i: 0, round: s.round + 1, missed: [] });
    show();
  }

  skipBtn.addEventListener('click', () => answer(null));
  nextBtn.addEventListener('click', next);
  $('#card-exit').addEventListener('click', stop);

  // Space or Enter goes on to the next card (or round).
  document.addEventListener('keydown', (e) => {
    if (!s || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== ' ' && e.key !== 'Enter') return;
    if (e.target.closest?.('button, a, input')) return; // it does its own thing
    if (!end.hidden) {
      e.preventDefault();
      endBtn.click();
    } else if (s.answered) {
      e.preventDefault();
      next();
    }
  });

  renderDecks();

  return {
    active: () => !!s,
    stop,
  };
}
