// A bottom sheet that can be pulled down out of the way, to a peek that
// keeps its top showing, and pushed back up, as on iOS: it follows the
// finger, stretches with resistance past either end, and on release goes on
// to wherever a flick was heading, leaving at the speed it was thrown.
//
// The offset is the `translate` property, so it never fights the `transform`
// the sheet slides in and out on. Each time the sheet settles, its resting
// offset goes in data-offset, for whoever needs to know how much of it shows.

// How far past an end a pull of `d` px gets, against a sheet of size `dim`
// (UIScrollView's rubber band).
const rubber = (d, dim) => (1 - 1 / ((d * 0.55) / dim + 1)) * dim;

// iOS's sheet curve. Its starting slope is 0.72 / 0.32 = 2.25: a settle over
// `dist` px in `ms` leaves at 2.25 · dist / ms px per ms.
const CURVE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const SLOPE = 0.72 / 0.32;
const SETTLE_MS = 460;

// `enabled()` says whether it can be pulled down now, `peek()` how many px
// of its top show when it's down. `onUser(down)` is told when a drag or a tap
// moves it.
export function bottomSheet(el, { enabled, peek, onUser }) {
  let offset = 0; // px it's pushed down
  let down = false;

  // The resting offset when down: all but the peek, which is measured from
  // the sheet's top whatever its offset is now.
  const downOffset = () => Math.max(0, Math.round(el.offsetHeight - peek()));

  function place(y, ms) {
    offset = y;
    el.style.setProperty('--sheet-ms', `${Math.round(ms)}ms`);
    el.style.setProperty('--sheet-curve', CURVE);
    el.classList.toggle('sheet-moving', ms === 0);
    el.style.translate = y ? `0 ${y}px` : '';
  }

  // Down or up. `speed`, px per ms toward the target, sets how fast it
  // leaves, so a flick carries straight on.
  function settle(toDown, { animate = true, speed = 0, user = false } = {}) {
    down = !!toDown && enabled();
    const target = down ? downOffset() : 0;
    const dist = Math.abs(target - offset);
    let ms = 0;
    if (animate && dist > 0.5) {
      ms = speed > 0.05 ? (SLOPE * dist) / speed : SETTLE_MS;
      ms = Math.max(220, Math.min(SETTLE_MS + 80, ms));
    }
    place(target, ms);
    el.classList.toggle('sheet-down', down);
    el.dataset.offset = String(target);
    if (user) onUser?.(down);
  }

  // Content coming and going changes the sheet's height, and with it where
  // it rests when down.
  new ResizeObserver(() => {
    if (down && !drag?.active) settle(true);
  }).observe(el);

  // ---------- dragging ----------

  let drag = null;
  const SLOP = 8;

  el.addEventListener('pointerdown', (e) => {
    if (drag || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || !enabled()) return;
    // Typing and picking suggestions keep their own gestures.
    if (e.target.closest('input, textarea, .suggest')) return;
    drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, last: e.clientY, from: offset, active: false, moves: [] };
  });

  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.active) {
      const dy = e.clientY - drag.y0;
      if (Math.abs(dy) < SLOP || Math.abs(dy) < Math.abs(e.clientX - drag.x0)) return;
      drag.active = true;
      // From here, so the sheet doesn't jump the slop.
      drag.y0 = drag.last = e.clientY;
      drag.from = offset;
      el.setPointerCapture(e.pointerId);
    }
    // Content taller than the sheet scrolls first, then the sheet moves.
    const step = e.clientY - drag.last;
    drag.last = e.clientY;
    const room = el.scrollHeight - el.clientHeight;
    if (room > 1 && offset <= 0) {
      const top = el.scrollTop;
      if ((step < 0 && top < room) || (step > 0 && top > 0)) {
        el.scrollTop = Math.max(0, Math.min(room, top - step));
        drag.y0 += step;
        return;
      }
    }
    const raw = drag.from + (e.clientY - drag.y0);
    const max = downOffset();
    const y = raw < 0 ? -rubber(-raw, el.offsetHeight) : raw > max ? max + rubber(raw - max, innerHeight) : raw;
    place(y, 0);
    drag.moves.push([e.timeStamp, e.clientY]);
    if (drag.moves.length > 6) drag.moves.shift();
  });

  function release(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    // The tap a drag ends in isn't one.
    const swallow = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    addEventListener('click', swallow, { capture: true });
    setTimeout(() => removeEventListener('click', swallow, { capture: true }), 60);
    // Speed over the last moments of the drag (px per ms, down positive).
    const recent = d.moves.filter(([t]) => e.timeStamp - t < 100);
    let v = 0;
    if (recent.length > 1) {
      const [t0, y0] = recent[0];
      const [t1, y1] = recent[recent.length - 1];
      if (t1 > t0) v = (y1 - y0) / (t1 - t0);
    }
    // Where it was heading: a flick goes the way it was thrown, a slow drag
    // stays on whichever side of halfway it was let go.
    const max = downOffset();
    const goDown = Math.abs(v) > 0.4 ? v > 0 : offset + v * 120 > max / 2;
    settle(goDown, { speed: Math.abs(v), user: true });
  }
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);

  // Down, a tap anywhere but a control brings it back up.
  el.addEventListener('click', (e) => {
    if (down && !e.target.closest('button, a, input, label, summary')) settle(false, { user: true });
  });

  return {
    settle,
    get down() {
      return down;
    },
  };
}
