import {
  geoArea,
  geoBounds,
  geoCentroid,
  geoContains,
  geoDistance,
  geoInterpolate,
  geoMercator,
  geoOrthographic,
  geoPath,
} from 'd3-geo';
import { feature, merge, mesh } from 'topojson-client';
import topo from './data/world.json';
import { mix, rgba } from './color.js';
import { fullName } from './names.js';
import { createGlobeRenderer } from './globe.js';

export const BG = '#101211';

// Border width in CSS pixels. Constant at every zoom level so lines don't
// shimmer or change weight while scaling.
const BORDER = 0.75;
// Mercator shapes are projected once at this scale, then drawn with a canvas
// transform, so panning and zooming the flat map never re-projects anything.
const UNIT = 1000;

const RAD = Math.PI / 180;
// Mercator is cropped to this latitude band. Antarctica is left out of the flat
// view: at Mercator scale it would swallow the bottom of the screen.
const LAT_TOP = 84;
const LAT_BOTTOM = -58;
const TAP_SLOP = 6;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const isAntarctica = (f) => f.properties.name === 'Antarctica';

// Land is filled as one merged shape and borders are stroked as one mesh, so
// every shared edge is drawn exactly once per frame.
function prepare() {
  const geoms = topo.objects.countries.geometries;
  return {
    landFlat: merge(topo, geoms.filter((g) => g.properties.name !== 'Antarctica')),
    borders: mesh(topo, topo.objects.countries, (a, b) => a !== b),
    features: feature(topo, topo.objects.countries).features,
  };
}

// Centroid of the largest polygon, so France centers on France rather than
// somewhere in the Atlantic between Paris and French Guiana.
function focusPoint(f) {
  const g = f.geometry;
  if (g.type !== 'MultiPolygon') return geoCentroid(f);
  let best = null;
  let max = -1;
  for (const coordinates of g.coordinates) {
    const poly = { type: 'Polygon', coordinates };
    const a = geoArea(poly);
    if (a > max) {
      max = a;
      best = poly;
    }
  }
  return geoCentroid(best);
}

function inBounds([[w, s], [e, n]], [lon, lat]) {
  if (lat < s || lat > n) return false;
  return w <= e ? lon >= w && lon <= e : lon >= w || lon <= e;
}

export function createMap(canvas, { mode: initialMode = 'globe', accent, onHover, onSelect }) {
  const ctx = canvas.getContext('2d');
  const data = prepare();
  const globeRenderer = createGlobeRenderer(topo);
  const countries = data.features.map((f, index) => ({
    f,
    index,
    name: fullName(f.properties.name),
    bounds: geoBounds(f),
    focus: focusPoint(f),
    flat: !isAntarctica(f),
    flatPath: null, // Path2D, built on first highlight
  }));

  // Only used for hit testing (invert); drawing goes through globeRenderer.
  const ortho = geoOrthographic().clipAngle(90);
  const merc = geoMercator();

  const unitMerc = geoMercator().scale(UNIT).translate([0, 0]);
  const unitPath = geoPath(unitMerc);
  const flatLand = new Path2D(unitPath(data.landFlat));
  const flatBorders = new Path2D(unitPath(data.borders));
  const flatPathFor = (c) => (c.flatPath ??= new Path2D(unitPath(c.f)));

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let mode = initialMode;
  let w = 0;
  let h = 0;
  let dpr = 1;
  let colors;

  const globe = { rot: [-12, -28], k: 1 };
  const flat = { cx: 0, cy: 0, k: 1 };
  let flatReady = false;

  let hover = null;
  let selected = null;

  let spinning = !reducedMotion;
  let anim = null;
  let inertia = null;
  let needsRender = true;
  let raf = 0;
  let last = 0;

  // ---------- geometry ----------

  // Phones get a globe that nearly fills the width; desktops leave more air.
  const globeRadius = () => (Math.min(w, h) / 2) * (w < 560 ? 0.94 : 0.86);
  // Fit the full width on landscape screens; on tall phone screens favour a
  // usable height and let the user pan sideways.
  const flatBase = () => Math.max(w / (2 * Math.PI), (h * 0.62) / (mercY(LAT_TOP) - mercY(LAT_BOTTOM)));
  const flatMinK = () => Math.min(1, w / (2 * Math.PI) / flatBase());

  function clampFlat() {
    const s = flatBase() * flat.k;
    const half = Math.PI * s;
    flat.cx = 2 * half <= w ? w / 2 : clamp(flat.cx, w - half, half);
    const top = s * mercY(LAT_TOP);
    const bot = s * mercY(LAT_BOTTOM);
    flat.cy = top - bot <= h ? h / 2 + (top + bot) / 2 : clamp(flat.cy, h + bot, top);
  }

  function centerFlatOn([lon, lat]) {
    const s = flatBase() * flat.k;
    flat.cx = w / 2 - s * lon * RAD;
    flat.cy = h / 2 + s * mercY(clamp(lat, -80, 80));
    clampFlat();
  }

  function projection() {
    if (mode === 'globe') {
      return ortho
        .scale(globeRadius() * globe.k)
        .translate([w / 2, h / 2])
        .rotate([globe.rot[0], globe.rot[1], 0]);
    }
    return merc.scale(flatBase() * flat.k).translate([flat.cx, flat.cy]);
  }

  function screenCenter() {
    const p = projection().invert([w / 2, h / 2]);
    return p && Number.isFinite(p[0]) ? p : null;
  }

  // ---------- rendering ----------

  function render() {
    needsRender = false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, w, h);
    if (mode === 'globe') renderGlobe();
    else renderFlat();
  }

  function renderGlobe() {
    const r = globeRadius() * globe.k;
    globeRenderer.project(-globe.rot[0], -globe.rot[1], r, w / 2, h / 2);

    ctx.beginPath();
    globeRenderer.strokeGraticule(ctx);
    ctx.strokeStyle = colors.faint;
    ctx.lineWidth = 0.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
    ctx.strokeStyle = colors.edge;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    globeRenderer.fillLand(ctx);
    ctx.fillStyle = colors.accent;
    ctx.fill();

    for (const [c, fill] of highlights()) {
      ctx.beginPath();
      globeRenderer.fillCountry(ctx, c.index);
      ctx.fillStyle = fill;
      ctx.fill();
    }

    ctx.beginPath();
    globeRenderer.strokeBorders(ctx);
    ctx.strokeStyle = BG;
    ctx.lineWidth = BORDER;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function renderFlat() {
    const s = (flatBase() * flat.k) / UNIT;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * flat.cx, dpr * flat.cy);

    ctx.fillStyle = colors.accent;
    ctx.fill(flatLand);

    for (const [c, fill] of highlights()) {
      ctx.fillStyle = fill;
      ctx.fill(flatPathFor(c));
    }

    ctx.strokeStyle = BG;
    ctx.lineWidth = BORDER / s;
    ctx.lineJoin = 'round';
    ctx.stroke(flatBorders);
  }

  function highlights() {
    const out = [];
    if (hover && hover !== selected && (mode === 'globe' || hover.flat)) out.push([hover, colors.hover]);
    if (selected && (mode === 'globe' || selected.flat)) out.push([selected, colors.selected]);
    return out;
  }

  function frame(now) {
    raf = 0;
    const dt = last ? Math.min(now - last, 50) : 0;
    last = now;
    let active = false;

    if (spinning && mode === 'globe' && !pointers.size) {
      globe.rot[0] += dt * 0.005;
      needsRender = active = true;
    }
    if (anim) {
      if (anim(now)) anim = null;
      needsRender = active = true;
    }
    if (inertia) {
      pan(inertia.vx * dt, inertia.vy * dt);
      const decay = Math.pow(0.93, dt / 16);
      inertia.vx *= decay;
      inertia.vy *= decay;
      if (Math.hypot(inertia.vx, inertia.vy) < 0.015) inertia = null;
      active = true;
    }

    if (needsRender) render();
    if (active) schedule();
    else last = 0;
  }

  function schedule() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  // Input only marks the frame dirty; drawing happens at most once per
  // animation frame no matter how many pointer events arrive.
  function invalidate() {
    needsRender = true;
    schedule();
  }

  // ---------- camera ----------

  function pan(dx, dy) {
    if (mode === 'globe') {
      const deg = 180 / (Math.PI * globeRadius() * globe.k);
      globe.rot[0] += dx * deg;
      globe.rot[1] = clamp(globe.rot[1] - dy * deg, -89, 89);
    } else {
      flat.cx += dx;
      flat.cy += dy;
      clampFlat();
    }
    invalidate();
  }

  function currentK() {
    return mode === 'globe' ? globe.k : flat.k;
  }

  function zoomTo(k, [px, py]) {
    if (mode === 'globe') {
      globe.k = clamp(k, 0.6, 16);
    } else {
      const k1 = clamp(k, flatMinK(), 40);
      const r = k1 / flat.k;
      flat.cx = px - (px - flat.cx) * r;
      flat.cy = py - (py - flat.cy) * r;
      flat.k = k1;
      clampFlat();
    }
    invalidate();
  }

  function flyTo([lon, lat]) {
    let t0 = 0;
    if (mode === 'globe') {
      const from = [-globe.rot[0], -globe.rot[1]];
      const to = [lon, lat];
      const interp = geoInterpolate(from, to);
      const dur = reducedMotion ? 1 : 450 + geoDistance(from, to) * 320;
      anim = (now) => {
        t0 ||= now;
        const t = Math.min(1, (now - t0) / dur);
        const [l, p] = interp(easeInOut(t));
        globe.rot = [-l, clamp(-p, -89, 89)];
        return t >= 1;
      };
    } else {
      const sx = flat.cx;
      const sy = flat.cy;
      centerFlatOn([lon, lat]);
      const tx = flat.cx;
      const ty = flat.cy;
      flat.cx = sx;
      flat.cy = sy;
      const dur = reducedMotion ? 1 : 500;
      anim = (now) => {
        t0 ||= now;
        const t = Math.min(1, (now - t0) / dur);
        const e = easeInOut(t);
        flat.cx = sx + (tx - sx) * e;
        flat.cy = sy + (ty - sy) * e;
        return t >= 1;
      };
    }
    schedule();
  }

  function stopMotion() {
    spinning = false;
    anim = null;
    inertia = null;
  }

  // ---------- hit testing ----------

  function hitTest(x, y) {
    const proj = projection();
    if (mode === 'globe' && Math.hypot(x - w / 2, y - h / 2) > proj.scale()) return null;
    const p = proj.invert([x, y]);
    if (!p || !Number.isFinite(p[0])) return null;
    for (const c of countries) {
      if (mode === 'flat' && !c.flat) continue;
      if (inBounds(c.bounds, p) && geoContains(c.f, p)) return c;
    }
    return null;
  }

  function setHover(c, x, y) {
    if (c !== hover) {
      hover = c;
      invalidate();
    }
    onHover?.(c?.name ?? null, x, y);
  }

  function select(c, { focus = true } = {}) {
    selected = c;
    onSelect?.(c?.name ?? null);
    if (c && focus) flyTo(c.focus);
    invalidate();
  }

  // ---------- input ----------

  const pointers = new Map();
  let gesture = null;
  let pinch = null;
  let hoverQueued = null;

  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  function pinchState() {
    const [a, b] = [...pointers.values()];
    return {
      dist: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1,
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
    };
  }

  function startGesture(p, t, moved) {
    gesture = { start: p, last: p, t0: t, lastT: t, moved, vx: 0, vy: 0 };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.set(e.pointerId, p);
    stopMotion();
    canvas.classList.add('dragging');

    if (pointers.size === 1) {
      startGesture(p, e.timeStamp, false);
    } else if (pointers.size === 2) {
      gesture.moved = true;
      const s = pinchState();
      pinch = { ...s, k: currentK() };
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);

    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse') {
        // Coalesce hover hit-tests to one per frame.
        const queued = hoverQueued;
        hoverQueued = p;
        if (!queued) {
          requestAnimationFrame(() => {
            const [x, y] = hoverQueued;
            hoverQueued = null;
            setHover(hitTest(x, y), x, y);
          });
        }
      }
      return;
    }

    pointers.set(e.pointerId, p);

    if (pointers.size === 1 && gesture) {
      if (!gesture.moved && Math.hypot(p[0] - gesture.start[0], p[1] - gesture.start[1]) > TAP_SLOP) {
        gesture.moved = true;
        if (hover) setHover(null);
      }
      if (gesture.moved) {
        const dx = p[0] - gesture.last[0];
        const dy = p[1] - gesture.last[1];
        const dt = Math.max(1, e.timeStamp - gesture.lastT);
        gesture.vx = 0.8 * (dx / dt) + 0.2 * gesture.vx;
        gesture.vy = 0.8 * (dy / dt) + 0.2 * gesture.vy;
        pan(dx, dy);
      }
      gesture.last = p;
      gesture.lastT = e.timeStamp;
    } else if (pointers.size >= 2 && pinch) {
      const s = pinchState();
      zoomTo((pinch.k * s.dist) / pinch.dist, s.mid);
      pan(s.mid[0] - pinch.mid[0], s.mid[1] - pinch.mid[1]);
      pinch.mid = s.mid;
    }
  });

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);

    if (pointers.size === 1) {
      // Pinch ended with one finger still down: continue as a drag from there.
      pinch = null;
      const [p] = pointers.values();
      startGesture(p, e.timeStamp, true);
      return;
    }
    if (pointers.size > 0) return;

    canvas.classList.remove('dragging');
    const g = gesture;
    gesture = null;
    pinch = null;
    if (!g) return;

    if (!g.moved && e.type === 'pointerup' && e.timeStamp - g.t0 < 600) {
      const [x, y] = local(e);
      const hit = hitTest(x, y);
      if (hit) select(hit);
      else if (selected) select(null);
      return;
    }

    const stale = e.timeStamp - g.lastT > 80;
    if (!stale && !reducedMotion && Math.hypot(g.vx, g.vy) > 0.05) {
      inertia = { vx: g.vx, vy: g.vy };
      schedule();
    }
  }

  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && !pointers.size) setHover(null);
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      stopMotion();
      // Trackpad pinches arrive as ctrl+wheel with small deltas.
      const unit = e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.0015;
      zoomTo(currentK() * Math.exp(-e.deltaY * unit), local(e));
    },
    { passive: false },
  );

  // ---------- size ----------

  function resize() {
    const center = flatReady && mode === 'flat' ? screenCenter() : null;
    const r = canvas.getBoundingClientRect();
    w = r.width;
    h = r.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    if (!flatReady) {
      centerFlatOn([12, 20]);
      flatReady = true;
    } else if (center) {
      centerFlatOn(center);
    } else {
      flat.k = Math.max(flat.k, flatMinK());
      clampFlat();
    }
    render();
  }

  new ResizeObserver(resize).observe(canvas);

  // ---------- public ----------

  function setAccent(hex) {
    colors = {
      accent: hex,
      hover: mix(hex, '#ffffff', 0.38),
      selected: mix(hex, '#ffffff', 0.72),
      faint: rgba(hex, 0.07),
      edge: rgba(hex, 0.22),
    };
    invalidate();
  }

  function setMode(next, { animate = true } = {}) {
    if (next === mode) return;
    const center = screenCenter();
    const apply = () => {
      stopMotion();
      hover = null;
      mode = next;
      if (center) {
        if (mode === 'globe') globe.rot = [-center[0], -clamp(center[1], -70, 70)];
        else centerFlatOn(center);
      }
      render();
    };
    if (!animate || reducedMotion) return apply();
    canvas.classList.add('fading');
    setTimeout(() => {
      apply();
      canvas.classList.remove('fading');
    }, 160);
  }

  setAccent(accent);
  schedule();

  return {
    setAccent,
    setMode,
    clearSelection: () => select(null),
  };
}
