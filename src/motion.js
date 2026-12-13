// Panels on the left (Learn's decks, a quiz card, Explore's sidebar) slide in
// from the edge when nothing was there, and out when nothing replaces them.
// When one replaces another in the same spot, sliding would open a gap to the
// map in between, so instead the new one fades in over the old, which stays
// put underneath until it's covered (style.css, .side-swap). Call this just
// before hiding one and showing the other.
let timer = 0;
export function swapSide() {
  const root = document.body;
  const ms = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur')) || 340;
  root.classList.add('side-swap');
  clearTimeout(timer);
  timer = setTimeout(() => root.classList.remove('side-swap'), ms + 80);
}
