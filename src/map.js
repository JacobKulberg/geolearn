import {
  geoArea,
  geoContains,
  geoDistance,
  geoInterpolate,
  geoMercator,
  geoOrthographic,
} from 'd3-geo';
import { feature } from 'topojson-client';
import { mix, rgba, parseHex, toHex } from './color.js';
import { fullName } from './names.js';
import { createGlobeRenderer } from './globe.js';
import { createFlatPaths } from './flat.js';
import { createMorphRenderer } from './morph.js';
import { hatchAreas } from './hatch.js';
import { createDetail } from './detail.js';
import { createFlatGL } from './flatgl.js';

export const BG = '#101211';
// Idle spin, in degrees of longitude per millisecond.
export const SPIN = 0.005;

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
// Islands and microstates (marked by build-data) smaller than this on screen
// (CSS px) get a dot so they can be seen and clicked. The dot hides again once zooming in makes the shape big enough.
const DOT_BELOW = 10;
// ...and fades out as the shape grows from this size to DOT_BELOW, so it
// never blinks out.
const DOT_FADE_FROM = 6;
const DOT_R = 5;
// Clicks and hovers this close to a dot's center pick it. Touch gets more room.
// The tight radius covers the drawn dot and always wins; the wide one only
// applies where no country shape is under the pointer (i.e. over water).
const DOT_HIT_TIGHT = DOT_R + 3;
const DOT_HIT_TIGHT_TOUCH = DOT_R + 7;
const DOT_HIT = 20;
const DOT_HIT_TOUCH = 28;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
// Matches --ease and --dur in style.css, so the map moves with the sidebar.
const INSET_MS = 340;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
// Gentler at the middle than easeInOut: for moves that shouldn't grab the eye.
const easeSoft = (t) => (1 - Math.cos(Math.PI * t)) / 2;
// Overshoots a little, then settles: the capital's star pops in.
const easeOutBack = (t) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

// Selecting a place draws its state/province lines and stars its capital as
// the map flies there. The star pops in first, then after LINE_DELAY every
// line draws at once, each from end to end over LINE_MS.
const STAR_MS = 420;
// Fraction of the fly-to after which the reveal starts.
const REVEAL_AT = 0.45;
const LINE_DELAY = 130;
const LINE_MS = 900;
const STAR_R = 7;
// Past this zoom (px per degree) the province lines are drawn from the
// place's full-detail file (fetched from a little before it), since the
// bundled ones are simplified and rounded to 0.01°.
const FINE_LINES_PX = 30;

// The home page shows the globe at this zoom, spinning; opening it grows the
// globe to full size over INTRO_MS (and shrinks it back on the way home).
const INTRO_K = 0.3;
const INTRO_MS = 1100;
// Island dots grow in between INTRO_K and this zoom, so the tiny globe isn't
// covered in them.
const DOTS_FULL_K = 0.6;
const GLOBE_MIN_K = 0.6;
// Mouse-wheel zooms ease in with this time constant; a wheel event with a
// |deltaY| of at least WHEEL_NOTCH is taken as a notch (trackpads send
// smaller ones).
const WHEEL_EASE_MS = 70;
const WHEEL_NOTCH = 50;
// How far in the map zooms, in CSS pixels per degree: about 100 m a pixel,
// the most 1:10m data can show, and about 1 m a pixel where there's
// street-level detail (around small places like Vatican City and Tuvalu; see
// detail.js), so Tuvalu's smallest islets fill a good part of the screen.
const MAX_PX = 1000;
const STREET_MAX_PX = 120000;
// Caps on the zoom factor itself, past anything the limits above allow.
const GLOBE_MAX_K = 100000;
const FLAT_MAX_K = 100000;
// Opening into Mercator, the globe grows over the first MORPH_ZOOM_END of
// MORPH_MS and unfolds from MORPH_FOLD_START on; going home runs it backwards,
// so it folds up and then shrinks.
const MORPH_MS = 1400;
// Switching between the globe and Mercator.
const TOGGLE_MS = 1000;
const MORPH_ZOOM_END = 0.6;
const MORPH_FOLD_START = 0.3;

// Runs fn when the browser is idle (or soon, where requestIdleCallback is
// missing), so optional setup never delays the first frame.
const whenIdle = (fn) =>
  window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 200);

function inBounds([[w, s], [e, n]], [lon, lat]) {
  if (lat < s || lat > n) return false;
  return w <= e ? lon >= w && lon <= e : lon >= w || lon <= e;
}

// `intro` starts on the home page's small spinning globe (see setIntro).
export function createMap(canvas, { topo, mode: initialMode = 'globe', accent, intro = false, onHover, onSelect }) {
  const screenCtx = canvas.getContext('2d');
  // What's drawn to: the screen, or while the map fades from one level of
  // detail to the next, `under` for the outgoing level (see render()).
  let ctx = screenCtx;
  const under = document.createElement('canvas');
  const underCtx = under.getContext('2d');
  // The flat map's fills go to a WebGL canvas under this one when they can
  // (see flatgl.js), which then only draws lines and dots over them.
  const glCanvas = document.createElement('canvas');
  glCanvas.setAttribute('aria-hidden', 'true');
  glCanvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100dvh;display:block;pointer-events:none';
  canvas.before(glCanvas);
  const gl = createFlatGL(glCanvas);
  // Which GL drawing a renderFlat() call is for ('main', 'under' or null),
  // and whether this frame's main and under passes went through GL.
  let glPass = null;
  let glMain = false;
  let glUnder = false;
  const labelFont = `600 12px ${getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif'}`;
  // Bounds and focus points are precomputed by build-data; GeoJSON features
  // are only decoded for countries that actually get hit-tested.
  // Countries, then disputed areas, then territories, then other places
  // (Antarctica); globe.js uses the same order. Territories carry `of`, the
  // country they belong to.
  const shapes = [
    ...topo.objects.countries.geometries.map((g) => [g, false, false]),
    ...topo.objects.disputed.geometries.map((g) => [g, true, false]),
    ...topo.objects.territories.geometries.map((g) => [g, false, false]),
    ...topo.objects.other.geometries.map((g) => [g, false, true]),
  ];
  const countries = shapes.map(([g, disputed, other], index) => ({
    geom: g,
    disputed,
    other,
    of: g.properties.of ? fullName(g.properties.of) : null,
    _f: null,
    get f() {
      return (this._f ??= feature(topo, this.geom));
    },
    index,
    name: fullName(g.properties.name),
    bounds: g.properties.bounds,
    focus: g.properties.focus,
    size: g.properties.size,
    dot: !!g.properties.dot,
    flatPath: null, // Path2D, built on first highlight
  }));

  // Each view's geometry is built the first time it's needed; the view not
  // shown at startup is prepared in idle time so toggling stays instant.
  let globeR = null;
  const getGlobe = () => (globeR ??= createGlobeRenderer(topo));

  // Only used for hit testing (invert); drawing goes through getGlobe().
  const ortho = geoOrthographic().clipAngle(90);
  const merc = geoMercator();

  let morphR = null;
  const getMorph = () => (morphR ??= createMorphRenderer(topo));

  let flatPaths = null;
  const getFlatPaths = () => (flatPaths ??= createFlatPaths(topo, UNIT));
  let flatShapes = null;
  // Land is filled as one merged shape and borders are stroked as one mesh, so
  // every shared edge is drawn exactly once per frame.
  const flatGeometry = () =>
    (flatShapes ??= {
      land: getFlatPaths().polygons(topo.objects.landFlat),
      borders: getFlatPaths().lines(topo.objects.borders),
      lakes: getFlatPaths().polygons(topo.objects.lakes),
      disputed: topo.objects.disputed.geometries.reduce((path, g) => {
        path.addPath(getFlatPaths().polygons(g));
        return path;
      }, new Path2D()),
      hatch: hatchAreas(topo.objects.disputed.geometries.map((g) => g.properties.bounds)).map(
        ({ width, lines }) => ({ width, path: getFlatPaths().rawLines(lines) }),
      ),
    });
  const flatPathFor = (c) => (c.flatPath ??= getFlatPaths().polygons(c.geom));

  // Zoomed in, shapes and borders come from detail tiles instead (see
  // detail.js); a tile arriving redraws the map.
  const detail = createDetail({
    disputed: countries.filter((c) => c.disputed).map((c) => c.index),
    onLoad: () => invalidate(),
  });
  for (const [i, lon, lat] of detail.focus) countries[i].focus = [lon, lat];

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let mode = initialMode;
  let w = 0;
  let h = 0;
  // Pixels on the left covered by the docked info sidebar. The map centers
  // itself in the rest, and the inset eases along with the sidebar.
  let inset = 0;
  let insetTarget = 0;
  let insetAnim = null;
  const viewW = () => w - inset;
  const midX = () => inset + viewW() / 2;
  // Pixels at the top and bottom covered by sheets (phones: the Learn decks,
  // a quiz card, a place's details) and the bar above them. The map centers
  // itself in what's left, easing along as they change.
  let insetT = 0;
  let insetB = 0;
  let insetTTarget = 0;
  let insetBTarget = 0;
  let insetYAnim = null;
  const viewH = () => h - insetT - insetB;
  const midY = () => insetT + viewH() / 2;
  const viewHTarget = () => h - insetTTarget - insetBTarget;
  let dpr = 1;
  // The most canvas pixels per CSS pixel the device gets. A device that
  // can't keep up (a slow phone filling a large high-density screen) is
  // stepped down, one notch at a time, for the rest of the visit: see
  // watchSpeed().
  let dprMax = 2;
  let colors;

  const globe = { rot: [-12, -28], k: intro ? INTRO_K : 1 };
  const flat = { cx: 0, cy: 0, k: 1 };
  let flatReady = false;

  let hover = null;
  let selected = null;
  // Learn mode: only the deck's countries (quiz.only) can be hovered or
  // picked, and a tap is an answer, handed to quiz.onPick instead of
  // selecting. The deck is tinted by how well each place is known
  // (quiz.tint), gray up to the accent color; the rest of the world is dimmed.
  // The answer shows as the selection (no province lines or capital, and its
  // dot ringed so it can be found) and a wrong pick in its own color
  // (quiz.wrong).
  let quiz = null;
  let wrong = null;
  const pickable = (c) => !quiz || (quiz.onPick !== undefined && quiz.only.has(c.name));
  const tintKey = (c) => `tint${Math.round(5 * clamp(quiz.tint?.get(c.name) ?? 0, 0, 1))}`;

  // ---------- paint ----------

  // Every color on the map eases from what it was to what it should be,
  // never jumps: the land (the accent, or dimmed for a quiz) and each place
  // that differs from it (tinted, hovered, selected, a wrong pick). A change
  // halfway through a fade carries on from wherever the color had got to.
  // A place whose color is null is the land's color, whatever that is now.
  const PAINT_MS = 210;
  const HOVER_MS = 70;
  const paintTarget = (c) =>
    c === selected
      ? colors.selected
      : c === wrong
        ? colors.wrong
        : c === hover
          ? colors.hover
          : quiz?.only.has(c.name)
            ? colors[tintKey(c)]
            : null;
  const landTarget = () => (quiz ? colors.out : colors.accent);
  const isLit = (color) => color === colors.selected || color === colors.wrong || color === colors.hover;
  // Fades: { from, to, t0, ms } (from and to as hex, or null for the land).
  let landFade = null;
  const paint = new Map(); // country → fade, for every place not plain land
  let painting = false; // some fade is still running
  // This frame's colors, from paintFrame().
  let land = '#000000';
  let paintGroups = []; // [[countries, color]], lit places last
  const paintOf = new Map(); // country → color, for the dots
  const flatGroupPaths = new Map(); // a group's countries as one Path2D (flat map)

  const mixHex = (a, b, t) => {
    if (t <= 0 || a === b) return a;
    if (t >= 1) return b;
    const ca = parseHex(a);
    const cb = parseHex(b);
    return toHex(ca.map((v, i) => v + (cb[i] - v) * t));
  };
  const fadeAt = (f, now) => (f.ms ? easeInOut(clamp((now - f.t0) / f.ms, 0, 1)) : 1);
  const fadeColor = (f, now) => mixHex(f.from ?? land, f.to ?? land, fadeAt(f, now));
  // How far a lit place's dot has grown (0 to 1), fading with its color.
  const growOf = (f, now) => f.grow0 + (f.grow1 - f.grow0) * fadeAt(f, now);

  function paintFrame(now = performance.now()) {
    painting = false;
    const lt = landTarget();
    if (!landFade) landFade = { from: lt, to: lt, t0: now, ms: 0 };
    if (landFade.to !== lt) landFade = { from: fadeColor(landFade, now), to: lt, t0: now, ms: reducedMotion ? 0 : PAINT_MS };
    land = mixHex(landFade.from, landFade.to, fadeAt(landFade, now));
    if (fadeAt(landFade, now) < 1) painting = true;

    const groups = new Map();
    const top = new Map();
    paintOf.clear();
    for (const c of countries) {
      const target = paintTarget(c);
      let f = paint.get(c);
      if (!f) {
        if (target === null) continue;
        f = { from: null, to: null, t0: now, ms: 0, grow0: 0, grow1: 0 };
        paint.set(c, f);
      }
      if (f.to !== target) {
        const quick = isLit(target) ? target === colors.hover : f.to === colors.hover;
        f.from = fadeColor(f, now);
        f.grow0 = growOf(f, now);
        f.grow1 = isLit(target) ? 1 : 0;
        f.to = target;
        f.t0 = now;
        f.ms = reducedMotion ? 0 : quick ? HOVER_MS : PAINT_MS;
      }
      const done = fadeAt(f, now) >= 1;
      if (done && target === null) {
        paint.delete(c);
        continue;
      }
      if (!done) painting = true;
      const color = done ? target : fadeColor(f, now);
      paintOf.set(c, color);
      const into = isLit(target) || isLit(f.from) ? top : groups;
      if (!into.has(color)) into.set(color, []);
      into.get(color).push(c);
    }
    paintGroups = [...groups, ...top].map(([color, cs]) => [cs, color]);
  }
  // A group's countries as one path, for the flat map at world scale.
  function flatGroupPath(cs) {
    if (cs.length === 1) return flatPathFor(cs[0]);
    const key = cs.map((c) => c.index).join(',');
    let path = flatGroupPaths.get(key);
    if (!path) {
      if (flatGroupPaths.size > 48) flatGroupPaths.clear();
      path = cs.reduce((p, c) => (p.addPath(flatPathFor(c)), p), new Path2D());
      flatGroupPaths.set(key, path);
    }
    return path;
  }

  // Province lines and capitals per place (admin.json), once loaded.
  let admin = null;
  // The selected place's lines and capitals, prepared for drawing, and when
  // their reveal started (null until the fly-to has landed).
  let reveal = null;

  let spinning = !reducedMotion;
  // The zoom the intro animation is heading for, while it runs.
  let introTarget = null;
  // The fold between the globe and Mercator, while it runs: how far along
  // (0 globe, 1 flat), which way, and the [lon, lat] it's centered on.
  let morph = null;
  let anim = null;
  // How far along the current fly-to is, 0 to 1.
  let flight = 1;
  let inertia = null;
  // A mouse-wheel zoom easing in: the log of the zoom it heads for, and the
  // screen point that stays put.
  let wheelZoom = null;
  let needsRender = true;
  let raf = 0;
  let last = 0;

  // ---------- geometry ----------

  // Phones get a globe that nearly fills the width; desktops leave more air.
  const radiusFor = (vw, vh = viewH()) => (Math.min(vw, vh) / 2) * (vw < 560 ? 0.94 : 0.86);
  const globeRadius = () => radiusFor(viewW());
  // At k = 1 the cropped latitude band exactly fills the screen height; the
  // map repeats horizontally, so width never constrains it.
  const flatBase = () => h / (mercY(LAT_TOP) - mercY(LAT_BOTTOM));
  const flatMinK = () => 1;
  const worldWidth = () => 2 * Math.PI * flatBase() * flat.k;

  // Wrap cx so the nearest world copy is centered within half a world of the
  // screen center (keeps numbers small during endless panning), and keep the
  // latitude band covering the full height.
  function clampFlat() {
    const s = flatBase() * flat.k;
    const W = 2 * Math.PI * s;
    if (!(W > 0)) return;
    flat.cx = midX() + ((((flat.cx - midX() + W / 2) % W) + W) % W) - W / 2;
    const top = s * mercY(LAT_TOP);
    const bot = s * mercY(LAT_BOTTOM);
    flat.cy = top - bot <= h ? h / 2 + (top + bot) / 2 : clamp(flat.cy, h + bot, top);
  }

  function centerFlatOn([lon, lat]) {
    const s = flatBase() * flat.k;
    flat.cx = midX() - s * wrapLon(lon) * RAD;
    flat.cy = midY() + s * mercY(clamp(lat, -80, 80));
    clampFlat();
  }

  function projection() {
    if (mode === 'globe') {
      return ortho
        .scale(globeRadius() * globe.k)
        .translate([midX(), midY()])
        .rotate([globe.rot[0], globe.rot[1], 0]);
    }
    return merc.scale(flatBase() * flat.k).translate([flat.cx, flat.cy]);
  }

  function screenCenter() {
    const p = projection().invert([midX(), midY()]);
    return p && Number.isFinite(p[0]) ? [wrapLon(p[0]), p[1]] : null;
  }

  // How zoomed in the view is, in CSS pixels per degree, for picking a detail
  // level. Mercator magnifies by 1 / cos(latitude), so the flat map goes by
  // the latitude in the middle of the screen.
  function detailPx() {
    if (mode === 'globe') return globeRadius() * globe.k * RAD;
    const S = flatBase() * flat.k;
    return (S * RAD) / Math.cos(Math.atan(Math.sinh((flat.cy - midY()) / S)));
  }

  // The globe's detail tiles, projected, or null to draw world.json.
  function globeDetail(r) {
    const lon = -globe.rot[0];
    const lat = -globe.rot[1];
    // What's on screen, in degrees, once the rim is out of view: from the
    // corners and edge midpoints, longitudes unwrapped round the center.
    let bbox = null;
    if (r > Math.hypot(Math.max(midX(), w - midX()), Math.max(midY(), h - midY()))) {
      const proj = projection();
      bbox = [Infinity, -Infinity, Infinity, -Infinity];
      for (const [sx, sy] of [[0, 0], [w / 2, 0], [w, 0], [w, h / 2], [w, h], [w / 2, h], [0, h], [0, h / 2]]) {
        const p = proj.invert([sx, sy]);
        if (!p || !Number.isFinite(p[0])) return detail.globe(detailPx(), lon, lat, midX(), midY(), r, w, h, null);
        const l = lon + wrapLon(p[0] - lon);
        bbox = [Math.min(bbox[0], l), Math.max(bbox[1], l), Math.min(bbox[2], p[1]), Math.max(bbox[3], p[1])];
      }
    }
    return detail.globe(detailPx(), lon, lat, midX(), midY(), r, w, h, bbox);
  }

  // `k` capped at the zoom limit for the place at screen point `at` (MAX_PX,
  // or STREET_MAX_PX where there's street-level detail). Never zooms out:
  // having zoomed in deep and panned away, the map just stops going deeper.
  function zoomLimit(k, at) {
    const k0 = currentK();
    if (k <= k0) return k;
    const p = geoAt(at[0], at[1]);
    const maxPx = p && detail.streetLevelAt(p) ? STREET_MAX_PX : MAX_PX;
    return Math.min(k, Math.max(k0, (maxPx * k0) / detailPx()));
  }

  // The flat map's detail tiles for the world copy whose 0° is at screen x
  // (s: screen px per UNIT), or null to draw world.json.
  function flatDetail(x, s) {
    const S = s * UNIT;
    const lat = (sy) => Math.atan(Math.sinh((flat.cy - sy) / S)) / RAD;
    const lon = (sx) => (sx - x) / S / RAD;
    return detail.flat(detailPx(), lon(-2), lon(w + 2), lat(h + 2), lat(-2), UNIT);
  }

  // ---------- rendering ----------

  // The level of detail the screen shows (-1 for world.json), and while it
  // changes, the fade from the one before: { from, t0 }. A new level is
  // drawn at once, with the old one drawn over it fading out, so coastlines
  // sharpening and islands and lakes coming in as the map zooms never jump.
  let shownLevel = -1;
  // Set as a fold between the views ends, for the next frame drawn.
  let morphLanded = false;
  let levelFade = null;
  const LEVEL_FADE_MS = 260;

  function render() {
    needsRender = false;
    detail.beginFrame();
    paintFrame();
    glMain = glUnder = false;
    glPass = 'main';
    drawView(screenCtx);
    glPass = null;
    let underAlpha = null;
    const level = morph ? -1 : detail.drawnLevel();
    const now = performance.now();
    // A finger on the map (or the glide after it) moves the map enough to
    // hide a level swapping straight in, and the fade would draw the map
    // twice a frame just when a phone can least afford it.
    const touching = pointers.size > 0 || inertia !== null;
    // Nor as a fold lands: the detail comes in as the motion stops, and
    // drawing two levels while the new one is first built made the landing
    // stall.
    const landing = shownLevel === -1 && level !== -1 && morphLanded;
    morphLanded = false;
    if (level !== shownLevel) {
      levelFade = morph || reducedMotion || touching || landing ? null : { from: shownLevel, t0: now };
      shownLevel = level;
    }
    if (touching) levelFade = null;
    if (levelFade) {
      const t = (now - levelFade.t0) / LEVEL_FADE_MS;
      if (t >= 1) levelFade = null;
      else {
        underAlpha = 1 - easeInOut(t);
        detail.setOverride(levelFade.from);
        glPass = glMain ? 'under' : null;
        drawView(underCtx);
        glPass = null;
        detail.setOverride(null);
        ctx = screenCtx;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = underAlpha;
        ctx.drawImage(under, 0, 0);
        ctx.restore();
      }
    }
    if (glMain) gl.present(glUnder ? underAlpha : null);
    // A color or a level of detail still fading needs the next frame too.
    if (painting || levelFade) {
      needsRender = true;
      schedule();
    }
  }

  function drawView(target) {
    ctx = target;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BG;
    // The flat map fills its own background (or clears it to show GL's).
    if (morph || mode === 'globe') ctx.fillRect(0, 0, w, h);
    if (morph) renderMorph();
    else if (mode === 'globe') renderGlobe();
    else renderFlat();
    ctx = screenCtx;
  }

  function renderGlobe() {
    const r = globeRadius() * globe.k;
    const globeRenderer = getGlobe();
    const dt = globeDetail(r);
    globeRenderer.project(-globe.rot[0], -globe.rot[1], r, midX(), midY(), !dt);
    const fillShape = (c) => {
      if (dt) for (const t of dt) t.fillShape(ctx, c.index);
      else globeRenderer.fillCountry(ctx, c.index);
    };

    ctx.beginPath();
    globeRenderer.strokeGraticule(ctx);
    ctx.strokeStyle = colors.faint;
    ctx.lineWidth = 0.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(midX(), midY(), r, 0, 2 * Math.PI);
    ctx.strokeStyle = colors.edge;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    if (dt) for (const t of dt) t.fillLand(ctx);
    else globeRenderer.fillLand(ctx);
    ctx.fillStyle = land;
    ctx.fill();

    for (const [cs, color] of paintGroups) {
      ctx.beginPath();
      for (const c of cs) fillShape(c);
      ctx.fillStyle = color;
      ctx.fill();
    }

    // Lakes go over the places' colors: the places still cover them, so a
    // lake is hovered and picked as the country it's in.
    ctx.beginPath();
    if (dt) for (const t of dt) t.fillLakes(ctx);
    else globeRenderer.fillLakes(ctx);
    ctx.fillStyle = BG;
    ctx.fill();

    const rvs = revealsNow();
    for (const rv of rvs) {
      const rvLines = revealLines(rv);
      if (!rvLines.length) continue;
      // Clipped to the country, so lines that run on into a disputed area or
      // a little past the coast don't show.
      ctx.save();
      ctx.globalAlpha = rv.alpha;
      ctx.beginPath();
      fillShape(rv.c);
      ctx.clip();
      ctx.beginPath();
      const pt = globePoint(r);
      for (const L of rvLines) trace(L, rv.elapsed, pt);
      ctx.strokeStyle = colors.province;
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    // Hatch disputed areas: geographic stripes clipped to their shapes, with
    // widths in degrees so the stripes scale with the globe.
    ctx.save();
    ctx.beginPath();
    if (dt) for (const t of dt) t.fillDisputed(ctx);
    else globeRenderer.fillDisputed(ctx);
    ctx.clip();
    ctx.strokeStyle = colors.hatch;
    ctx.lineCap = 'butt';
    globeRenderer.strokeHatch(ctx, (width) => {
      ctx.lineWidth = r * width * RAD;
      ctx.stroke();
    });
    ctx.restore();

    ctx.beginPath();
    if (dt) for (const t of dt) t.strokeBorders(ctx);
    else globeRenderer.strokeBorders(ctx);
    ctx.strokeStyle = BG;
    ctx.lineWidth = BORDER;
    ctx.lineJoin = 'round';
    ctx.stroke();

    drawDots(visibleDots());
    for (const rv of rvs) drawCapitals(rv, capitalSpots(rv));
  }

  function renderFlat() {
    const s = (flatBase() * flat.k) / UNIT;
    const W = worldWidth();
    // Before the first resize the canvas has no size, and W = 0 would make the
    // tiling loops below spin forever.
    if (!(W > 0)) return;
    const { land: landPath, borders, disputed, hatch, lakes } = flatGeometry();
    // Lines of a country across the antimeridian (Russia, Fiji) may be
    // unwrapped onto the other side of the world from its shape, so they are
    // also tried one world over in both directions.
    const rvs = revealsNow();
    const rvDraw = rvs
      .map((rv) => ({ rv, rvLines: revealLines(rv), shifts: rv.c.bounds[0][0] > rv.c.bounds[1][0] ? [-1, 0, 1] : [0] }))
      .filter((d) => d.rvLines.length);

    // Draw one copy of the world per period that intersects the viewport.
    // world.json's shapes crossing the antimeridian spill up to ~20° past a
    // copy's edge, so copies within that much of the viewport are drawn too.
    // (Detail tiles stop at ±180°, where the next copy takes over.)
    const spill = W / 18;
    let x0 = flat.cx;
    while (x0 - W / 2 - spill > 0) x0 -= W;
    if (x0 - W / 2 > 0) x0 -= W;
    while (x0 + W / 2 + spill <= 0) x0 += W;
    const copies = [];
    for (let x = x0; x - W / 2 - spill < w; x += W) copies.push([x, flatDetail(x, s)]);

    // Fills through GL only where every copy has its tiles (world.json's
    // paths are drawn by the 2D canvas, as before the tiles arrive).
    const viaGL = !!(glPass && gl?.ok && copies.every(([, dt]) => dt));
    if (viaGL) {
      ctx.clearRect(0, 0, w, h);
      gl.begin(glPass, parseHex(BG));
      if (glPass === 'main') glMain = true;
      else glUnder = true;
    } else {
      ctx.fillRect(0, 0, w, h);
    }

    for (const [x, dt] of copies) {
      // world.json is drawn in this copy's map space; detail tiles each
      // relative to their own corner (see detail.js), so street-level zooms
      // don't run out of canvas precision.
      const copySpace = () => ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * x, dpr * flat.cy);
      const tileSpace = (t) =>
        ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (x + s * t.origin[0]), dpr * (flat.cy + s * t.origin[1]));
      // A path from the tiles' `part`s (or world.json's path), in CSS pixels,
      // for clipping to.
      const onScreen = (part, coarsePath) => {
        const out = new Path2D();
        if (!dt) out.addPath(coarsePath, new DOMMatrix([s, 0, 0, s, x, flat.cy]));
        else {
          for (const t of dt) {
            const p = part(t);
            if (p) out.addPath(p, new DOMMatrix([s, 0, 0, s, x + s * t.origin[0], flat.cy + s * t.origin[1]]));
          }
        }
        return out;
      };
      const fillShape = (c) => {
        if (!dt) {
          copySpace();
          ctx.fill(flatPathFor(c));
          return;
        }
        for (const t of dt) {
          const p = t.shape(c.index);
          if (!p) continue;
          tileSpace(t);
          ctx.fill(p);
        }
      };

      if (viaGL) {
        // [fan, first, count, s, e, f] for each tile's part `range(fan)`.
        const items = (range) =>
          dt.map((t) => {
            const fan = t.fan();
            const [first, count] = range(fan) ?? [0, 0];
            return [fan, first, count, s, x + s * t.origin[0], flat.cy + s * t.origin[1]];
          });
        gl.fill(items((f) => [0, f.land]), parseHex(land), w, h);
        for (const [cs, color] of paintGroups) {
          const list = [];
          for (const t of dt) {
            const fan = t.fan();
            for (const c of cs) {
              const r = fan.shapes.get(c.index);
              if (r) list.push([fan, r[0], r[1], s, x + s * t.origin[0], flat.cy + s * t.origin[1]]);
            }
          }
          gl.fill(list, parseHex(color), w, h);
        }
        gl.fill(items((f) => f.lakes), parseHex(BG), w, h);
      }

      ctx.fillStyle = land;
      if (viaGL) {
        // Filled above.
      } else if (dt) {
        for (const t of dt) {
          tileSpace(t);
          ctx.fill(t.land);
        }
      } else {
        copySpace();
        ctx.fill(landPath);
      }

      for (const [cs, color] of viaGL ? [] : paintGroups) {
        ctx.fillStyle = color;
        if (dt) for (const c of cs) fillShape(c);
        else {
          copySpace();
          ctx.fill(flatGroupPath(cs));
        }
      }

      ctx.fillStyle = BG;
      if (viaGL) {
        // Filled above.
      } else if (dt) {
        for (const t of dt) {
          if (!t.lakes) continue;
          tileSpace(t);
          ctx.fill(t.lakes);
        }
      } else {
        copySpace();
        ctx.fill(lakes);
      }

      // Province lines are traced in CSS pixels, computed in double precision.
      for (const { rv, rvLines, shifts } of rvDraw) {
        ctx.save();
        ctx.globalAlpha = rv.alpha;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clip(onScreen((t) => t.shape(rv.c.index), dt ? null : flatPathFor(rv.c)));
        ctx.beginPath();
        for (const k of shifts) {
          const off = k * 2 * Math.PI * UNIT;
          for (const L of rvLines) trace(L, rv.elapsed, (L, i) => [x + (L.FX[i] + off) * s, flat.cy + L.FY[i] * s]);
        }
        ctx.strokeStyle = colors.province;
        ctx.lineWidth = 1;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }

      // Same hatching as the globe; user space here is the projected map, so
      // the width is in map units and scales with zoom.
      if (!dt || dt.some((t) => t.disputed)) {
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clip(onScreen((t) => t.disputed, disputed));
        copySpace();
        ctx.strokeStyle = colors.hatch;
        ctx.lineCap = 'butt';
        for (const area of hatch) {
          ctx.lineWidth = area.width * RAD * UNIT;
          ctx.stroke(area.path);
        }
        ctx.restore();
      }

      ctx.strokeStyle = BG;
      ctx.lineWidth = BORDER / s;
      ctx.lineJoin = 'round';
      if (dt) {
        for (const t of dt) {
          tileSpace(t);
          ctx.stroke(t.borders);
        }
      } else {
        copySpace();
        ctx.stroke(borders);
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawDots(visibleDots());
    for (const rv of rvs) drawCapitals(rv, capitalSpots(rv));
  }

  // ---------- provinces and capital ----------

  // Decodes and measures the selected place's lines and capitals.
  function prepareReveal(c) {
    const data = admin?.[c.name];
    if (!data) return { c, lines: [], capitals: [], t0: null };
    const capitals = (data.capitals ?? []).map(([name, lon, lat]) => ({ name, lon, lat }));
    const lines = prepareLines(data.lines, 100);
    return { c, lines, capitals, t0: null, end: Math.max(STAR_MS, LINE_DELAY + LINE_MS), fineFile: data.fine, fine: null };
  }

  // The lines to draw for the reveal at the current zoom. Zoomed in, the
  // full-detail ones, fetched the first time they're nearly needed.
  function revealLines(rv) {
    const px = detailPx();
    if (rv.fineFile && !rv.fineAsked && px >= FINE_LINES_PX * 0.7) {
      rv.fineAsked = true;
      fetch(`${import.meta.env.BASE_URL}admin/${rv.fineFile}`)
        .then((r) => {
          if (!r.ok) throw new Error(`province lines: HTTP ${r.status}`);
          return r.json();
        })
        .then((enc) => {
          rv.fine = prepareLines(enc, 1e5);
          invalidate();
        })
        .catch(() => {});
    }
    return px >= FINE_LINES_PX && rv.fine ? rv.fine : rv.lines;
  }

  // Decodes delta-encoded lines in units of 1 / scale degrees. Each line gets
  // unit vectors (globe), Mercator coordinates in UNIT space (flat), and its
  // running length.
  function prepareLines(encoded, scale) {
    const unit = (lon, lat) => {
      const cp = Math.cos(lat * RAD);
      return [cp * Math.cos(lon * RAD), cp * Math.sin(lon * RAD), Math.sin(lat * RAD)];
    };
    return encoded.map((enc) => {
      const pts = [];
      for (let i = 0, x = 0, y = 0; i < enc.length; i += 2) {
        x += enc[i];
        y += enc[i + 1];
        pts.push([x / scale, y / scale]);
      }
      const n = pts.length;
      const L = {
        n,
        X: new Float64Array(n),
        Y: new Float64Array(n),
        Z: new Float64Array(n),
        FX: new Float64Array(n),
        FY: new Float64Array(n),
        cum: new Float64Array(n),
      };
      let prevLon = pts[0][0];
      for (let i = 0; i < n; i++) {
        let [lon, lat] = pts[i];
        while (lon - prevLon > 180) lon -= 360;
        while (lon - prevLon < -180) lon += 360;
        prevLon = lon;
        const [x, y, z] = unit(lon, lat);
        L.X[i] = x;
        L.Y[i] = y;
        L.Z[i] = z;
        L.FX[i] = lon * RAD * UNIT;
        L.FY[i] = -mercY(clamp(lat, -89, 89)) * UNIT;
        if (i) {
          const dx = x - L.X[i - 1];
          const dy = y - L.Y[i - 1];
          const dz = z - L.Z[i - 1];
          L.cum[i] = L.cum[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
      }
      return L;
    });
  }

  // The reveal to draw this frame, with how far along it is (ms), or null.
  function revealState() {
    if (!reveal || reveal.t0 === null) return null;
    reveal.elapsed = reducedMotion ? Infinity : performance.now() - reveal.t0;
    return reveal;
  }
  // Every reveal to draw this frame, each with its opacity: the selected
  // place's (not during a quiz), and the one before it while it fades out.
  const REVEAL_OUT_MS = 320;
  let leaving = null; // { rv, t0 }
  function revealsNow() {
    const out = [];
    if (leaving) {
      const a = 1 - easeInOut(clamp((performance.now() - leaving.t0) / REVEAL_OUT_MS, 0, 1));
      if (a <= 0 || reducedMotion) leaving = null;
      else out.push(Object.assign(leaving.rv, { alpha: a }));
    }
    const rv = !quiz && revealState();
    if (rv) out.push(Object.assign(rv, { alpha: 1 }));
    return out;
  }

  // Projects vertex i of a line onto the globe, or null if it's round the back.
  function globePoint(r) {
    const l = -globe.rot[0] * RAD;
    const p = -globe.rot[1] * RAD;
    const sl = Math.sin(l);
    const cl = Math.cos(l);
    const sp = Math.sin(p);
    const cp = Math.cos(p);
    const x0 = midX();
    const y0 = midY();
    return (L, i) => {
      const x = L.X[i];
      const y = L.Y[i];
      const z = L.Z[i];
      if (cp * cl * x + cp * sl * y + sp * z <= 0) return null;
      return [x0 + r * (-sl * x + cl * y), y0 - r * (-sp * cl * x - sp * sl * y + cp * z)];
    };
  }

  // Adds the part of a line drawn so far to the current path.
  function trace(L, elapsed, pt) {
    const t = clamp((elapsed - LINE_DELAY) / LINE_MS, 0, 1);
    if (t <= 0) return;
    const upto = easeOut(t) * L.cum[L.n - 1];
    let prev = null;
    for (let i = 0; i < L.n; i++) {
      const q = pt(L, i);
      if (L.cum[i] > upto) {
        if (prev && q) {
          const f = (upto - L.cum[i - 1]) / (L.cum[i] - L.cum[i - 1]);
          ctx.lineTo(prev[0] + (q[0] - prev[0]) * f, prev[1] + (q[1] - prev[1]) * f);
        }
        return;
      }
      if (q) {
        if (prev) ctx.lineTo(q[0], q[1]);
        else ctx.moveTo(q[0], q[1]);
      }
      prev = q;
    }
  }

  // Screen positions of the capitals, as [capital, x, y]; on the flat map,
  // once per world copy.
  function capitalSpots(rv) {
    const out = [];
    const proj = projection();
    const center = [-globe.rot[0], -globe.rot[1]];
    const W = worldWidth();
    for (const cap of rv.capitals) {
      const at = [cap.lon, cap.lat];
      if (mode === 'globe') {
        if (geoDistance(at, center) > Math.PI / 2 - 0.01) continue;
        const [x, y] = proj(at);
        out.push([cap, x, y]);
        continue;
      }
      if (!(W > 0)) continue;
      // Wide enough a margin for the label to the right of the star.
      let [x, y] = proj(at);
      x -= Math.ceil((x + 200) / W) * W;
      for (x += W; x < w + STAR_R; x += W) out.push([cap, x, y]);
    }
    return out;
  }

  function drawCapitals(rv, spots) {
    const t = clamp(rv.elapsed / STAR_MS, 0, 1);
    if (t <= 0) return;
    const r = STAR_R * easeOutBack(t);
    const fade = clamp((rv.elapsed - STAR_MS * 0.4) / 300, 0, 1);
    ctx.lineJoin = 'round';
    ctx.globalAlpha = rv.alpha;
    for (const [cap, x, y] of spots) {
      ctx.beginPath();
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        const rr = k % 2 ? r * 0.45 : r;
        ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
      }
      ctx.closePath();
      ctx.fillStyle = colors.star;
      ctx.strokeStyle = colors.starEdge;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fill();

      if (fade <= 0) continue;
      ctx.save();
      ctx.globalAlpha = fade * rv.alpha;
      ctx.font = labelFont;
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3;
      ctx.strokeStyle = BG;
      const tx = x + STAR_R + 5 - 4 * (1 - fade);
      ctx.strokeText(cap.name, tx, y);
      ctx.fillStyle = colors.label;
      ctx.fillText(cap.name, tx, y);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // ---------- dots for tiny shapes ----------

  // Screen positions of every shape currently too small to see, as
  // [country, x, y, size] (the shape's size on screen, px). On the flat map a
  // dot is listed once per world copy.
  function visibleDots() {
    const out = [];
    const proj = projection();
    if (mode === 'globe') {
      const pxPerDeg = proj.scale() * RAD;
      const center = [-globe.rot[0], -globe.rot[1]];
      for (const c of countries) {
        if (!c.dot || c.size * pxPerDeg >= DOT_BELOW) continue;
        if (geoDistance(c.focus, center) > Math.PI / 2 - 0.01) continue;
        const [x, y] = proj(c.focus);
        out.push([c, x, y, c.size * pxPerDeg]);
      }
      return out;
    }
    const W = worldWidth();
    if (!(W > 0)) return out;
    const basePx = proj.scale() * RAD;
    for (const c of countries) {
      if (!c.dot) continue;
      // Mercator stretches shapes by 1 / cos(latitude).
      const size = (c.size * basePx) / Math.cos(c.focus[1] * RAD);
      if (size >= DOT_BELOW) continue;
      let [x, y] = proj(c.focus);
      if (y < -DOT_HIT || y > h + DOT_HIT) continue;
      x -= Math.ceil((x + DOT_HIT) / W) * W;
      for (x += W; x < w + DOT_HIT; x += W) out.push([c, x, y, size]);
    }
    return out;
  }

  function drawDots(dots, scale = mode === 'globe' ? smoothstep(INTRO_K, DOTS_FULL_K, globe.k) : 1) {
    if (!scale) return;
    ctx.lineWidth = 1.5 * scale;
    ctx.strokeStyle = BG;
    for (const [c, x, y, size] of dots) {
      const fade = 1 - smoothstep(DOT_FADE_FROM, DOT_BELOW, size);
      if (fade <= 0) continue;
      ctx.globalAlpha = fade;
      const lit = c === selected ? colors.selected : c === wrong ? colors.wrong : null;
      // Lit, a dot grows by a pixel as its color fades in.
      const f = paint.get(c);
      const grow = f ? growOf(f, performance.now()) : 0;
      ctx.beginPath();
      ctx.arc(x, y, (DOT_R + grow) * scale, 0, 2 * Math.PI);
      ctx.fillStyle = paintOf.get(c) ?? land;
      ctx.fill();
      ctx.stroke();
      if (quiz && lit && grow > 0) {
        ctx.beginPath();
        ctx.arc(x, y, (DOT_R + 6) * scale, 0, 2 * Math.PI);
        ctx.strokeStyle = lit;
        ctx.lineWidth = 2 * scale;
        ctx.globalAlpha = grow * fade;
        ctx.stroke();
        ctx.lineWidth = 1.5 * scale;
        ctx.strokeStyle = BG;
      }
    }
    ctx.globalAlpha = 1;
  }

  function dotAt(x, y, radius) {
    let best = null;
    let bestD = radius;
    for (const [c, dx, dy] of visibleDots()) {
      if (!pickable(c)) continue;
      const d = Math.hypot(x - dx, y - dy);
      if (d <= bestD) {
        best = c;
        bestD = d;
      }
    }
    return best;
  }

  // The gaps between frames while the map keeps animating. If the median of
  // a run of them is under 25 fps (a cap of 30 to save power is left alone),
  // drawing is too slow: the canvas drops to the next resolution step.
  const DPR_STEPS = [2, 1.5, 1.25, 1];
  const gaps = [];
  function watchSpeed(gap) {
    gaps.push(gap);
    if (gaps.length < 45) return;
    const median = gaps.sort((a, b) => a - b)[gaps.length >> 1];
    gaps.length = 0;
    if (median <= 40 || dpr <= 1) return;
    dprMax = DPR_STEPS.find((d) => d < dpr - 0.01) ?? 1;
    resize();
  }

  function frame(now) {
    raf = 0;
    if (last) watchSpeed(now - last);
    const dt = last ? Math.min(now - last, 50) : 0;
    last = now;
    let active = false;

    if (spinning && mode === 'globe' && !pointers.size) {
      globe.rot[0] += dt * SPIN;
      needsRender = active = true;
    }
    // Before the fly-to, which centers on midX().
    if (insetAnim) {
      if (insetAnim(now)) insetAnim = null;
      needsRender = active = true;
    }
    if (insetYAnim) {
      if (insetYAnim(now)) insetYAnim = null;
      needsRender = active = true;
    }
    if (anim) {
      if (anim(now)) anim = null;
      needsRender = active = true;
    }
    if (morph) {
      morph.p = clamp(morph.p + (morph.dir * dt) / morph.ms, 0, 1);
      if (morph.p === (morph.dir > 0 ? 1 : 0)) endMorph();
      needsRender = active = true;
    }
    // The reveal starts partway through the fly-to, once the place is nearly
    // in view and the motion is easing out, and once the data is in.
    if (reveal && reveal.t0 === null && (!anim || flight >= REVEAL_AT) && admin) {
      reveal = prepareReveal(reveal.c);
      reveal.t0 = now;
    }
    if (leaving || (reveal?.t0 != null && !reducedMotion && now - reveal.t0 < reveal.end)) {
      needsRender = active = true;
    }
    if (wheelZoom) {
      const k0 = currentK();
      const left = wheelZoom.to - Math.log(k0);
      const step = Math.abs(left) < 0.002 ? left : left * (1 - Math.exp(-(dt || 16) / WHEEL_EASE_MS));
      zoomTo(Math.exp(Math.log(k0) + step), wheelZoom.at);
      // Done, or held at a limit.
      if (step === left || currentK() === k0) wheelZoom = null;
      active = true;
    }
    if (inertia) {
      pan(inertia.vx * dt, inertia.vy * dt);
      const decay = Math.pow(0.93, dt / 16);
      inertia.vx *= decay;
      inertia.vy *= decay;
      if (Math.hypot(inertia.vx, inertia.vy) < 0.015) inertia = null;
      active = true;
    }

    // Re-hit-test the resting mouse whenever the mouse moved or the view
    // changed underneath it (spin, fly-to, inertia, wheel zoom).
    if (mouse && !pointers.size && !morph && (mouseMoved || needsRender)) {
      const [x, y] = mouse;
      const c = hitTest(x, y);
      if (c !== hover) {
        hover = c;
        needsRender = true;
      }
      onHover?.(c?.name ?? null, x, y, c?.of);
    }
    mouseMoved = false;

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
    k = zoomLimit(k, [px, py]);
    if (mode === 'globe') {
      // Pull the place under the cursor back under it after the zoom. The
      // pull fades out towards the rim, where a small cursor offset would mean
      // a big rotation and the view would lurch or swing round.
      let proj = projection();
      const edge = Math.hypot(px - midX(), py - midY()) / proj.scale();
      const weight = 1 - smoothstep(0.7, 0.95, edge);
      const before = weight > 0 ? proj.invert([px, py]) : null;
      globe.k = clamp(k, GLOBE_MIN_K, GLOBE_MAX_K);
      if (before && Number.isFinite(before[0])) {
        proj = projection();
        const s = proj(before);
        // Panning converts pixels to degrees evenly, with no blow-up near the
        // poles, so it can't spin the globe the way rotating by lon/lat can.
        if (s) pan((px - s[0]) * weight, (py - s[1]) * weight);
      }
    } else {
      const k1 = clamp(k, flatMinK(), FLAT_MAX_K);
      const r = k1 / flat.k;
      flat.cx = px - (px - flat.cx) * r;
      flat.cy = py - (py - flat.cy) * r;
      flat.k = k1;
      clampFlat();
    }
    invalidate();
  }

  // The outer ring of the main landmass of c: only the polygon with the most
  // area counts, so France is metropolitan France rather than everything out
  // to Réunion.
  function mainRing(c) {
    if (c.ring) return c.ring;
    const g = c.f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    let main = polys[0];
    let max = -1;
    for (const coordinates of polys) {
      const a = geoArea({ type: 'Polygon', coordinates });
      if (a > max) [max, main] = [a, coordinates];
    }
    return (c.ring = main[0]);
  }

  // How far the points of `rings` reach from `center`: as an angle (globe),
  // and as half-spans in radians of longitude and Mercator y (flat).
  function reach([fl, fp], rings) {
    const fy = mercY(clamp(fp, -85, 85));
    let ang = 0;
    let dx = 0;
    let dy = 0;
    for (const ring of rings) {
      for (const p of ring) {
        ang = Math.max(ang, geoDistance([fl, fp], p));
        dx = Math.max(dx, Math.abs(wrapLon(p[0] - fl)) * RAD);
        dy = Math.max(dy, Math.abs(mercY(clamp(p[1], -85, 85)) - fy));
      }
    }
    return { ang, dx, dy };
  }

  // How far the main landmass of c reaches from its focus point.
  const extentOf = (c) => (c.extent ??= reach(c.focus, [mainRing(c)]));

  // The zoom at which c fits comfortably in the view the map is settling
  // into. Never below the default zoom, which already shows a whole hemisphere
  // or the whole map.
  // `share` is how much of the view it should fill.
  function fitK(c, share = 0.8) {
    return fitExtent(extentOf(c), share);
  }

  // The same for any extent (see reach).
  function fitExtent({ ang, dx, dy }, share = 0.8) {
    const vw = w - insetTarget;
    const vh = viewHTarget();
    if (mode === 'globe') {
      const room = (Math.min(vw, vh) / 2) * share;
      return Math.max(1, room / (radiusFor(vw, vh) * Math.sin(Math.max(1e-6, Math.min(ang, Math.PI / 2)))));
    }
    const base = flatBase();
    return Math.max(
      flatMinK(),
      Math.min((vw * share) / (2 * base * Math.max(1e-6, dx)), (vh * share) / (2 * base * Math.max(1e-6, dy))),
    );
  }

  // A close-up: c fills about a fifth of the view, so a small place reads
  // clearly with its neighbors still round it. Tiny ones stop at CLOSE_MAX
  // times the default zoom, near enough for their marker to stand out.
  // On a phone a fifth of what shows of the map (above the quiz card) is a
  // strip a few dozen pixels wide, which left a mid-size place like Angola
  // at the whole globe's zoom. So it's at least CLOSE_MIN_PX across, about
  // what a desktop close-up makes it.
  const CLOSE_SHARE = 0.18;
  const CLOSE_MIN_PX = 140;
  const CLOSE_MAX = 12;
  const closeShare = () => {
    const side = Math.min(w - insetTarget, viewHTarget());
    return side > 0 ? Math.min(0.6, Math.max(CLOSE_SHARE, CLOSE_MIN_PX / side)) : CLOSE_SHARE;
  };
  // A long or mid-size place (Chile, Peru) a fifth of the view across is
  // smaller than the default zoom already shows it, which left the close-up
  // at the whole globe. So it's always at least CLOSE_MIN times the default
  // zoom, unless that would no longer fit it in the view.
  const CLOSE_MIN = 2;
  const closeK = (c) => {
    const base = mode === 'globe' ? 1 : flatMinK();
    const k = Math.min(fitK(c, closeShare()), base * CLOSE_MAX);
    return Math.max(k, Math.min(base * CLOSE_MIN, fitK(c, 0.85)));
  };

  // Centers on c and, if it is zoomed in too far to show the whole country,
  // zooms out until it fits. It never zooms in: small countries stay small.
  const flyTo = (c) => flyToPoint(c.focus, fitK(c));

  // Centers on [lon, lat], zooming out to kFit if zoomed in further. `soft`
  // takes a little longer over it and eases more gently.
  // `exact` goes to kFit whichever way that is, zooming in too. `instant`
  // just goes there.
  function flyToPoint([lon, lat], kFit, { soft = false, exact = false, instant = false } = {}) {
    const ease = soft ? easeSoft : easeInOut;
    const slow = (d) => (soft ? Math.min(1700, Math.max(900, d * 1.25)) : d);
    // Picked mid-fold: finish it, so the flight runs in the view it ends in.
    if (morph) endMorph();
    const k0 = currentK();
    // Picked while the globe is still growing from the home page: aim for the
    // size it was growing to, not the size it has reached so far.
    const k1 = exact ? kFit : Math.min(mode === 'globe' ? (introTarget ?? k0) : k0, kFit);
    introTarget = null;
    // Zoom on a log scale, so every halving takes the same time.
    const zoomAt = (e) => k0 * Math.pow(k1 / k0, e);
    const zoomDur = 500 + 260 * Math.abs(Math.log(k0 / k1));
    if (instant) {
      anim = null;
      flight = 1;
      if (mode === 'globe') {
        globe.rot = [-lon, clamp(-lat, -89, 89)];
        globe.k = k1;
      } else {
        flat.k = k1;
        centerFlatOn([lon, lat]);
      }
      invalidate();
      return;
    }
    let t0 = 0;
    flight = 0;
    if (mode === 'globe') {
      const from = [-globe.rot[0], -globe.rot[1]];
      const to = [lon, lat];
      const interp = geoInterpolate(from, to);
      const dur = reducedMotion ? 1 : slow(Math.min(1400, Math.max(450 + geoDistance(from, to) * 320, zoomDur)));
      anim = (now) => {
        t0 ||= now;
        const t = Math.min(1, (now - t0) / dur);
        const e = ease(t);
        const [l, p] = interp(e);
        globe.rot = [-l, clamp(-p, -89, 89)];
        globe.k = zoomAt(e);
        flight = t;
        return t >= 1;
      };
    } else {
      // Animate the center in degrees, not pixels, so the view easing over for
      // the sidebar mid-flight still lands on the target.
      const [sl, sp] = screenCenter() ?? [lon, lat];
      // The short way round, i.e. to whichever copy of the target is closest.
      const dl = ((((lon - sl + 180) % 360) + 360) % 360) - 180;
      const dur = reducedMotion ? 1 : slow(Math.min(1400, Math.max(550, zoomDur)));
      anim = (now) => {
        t0 ||= now;
        const t = Math.min(1, (now - t0) / dur);
        const e = ease(t);
        flat.k = zoomAt(e);
        centerFlatOn([sl + dl * e, sp + (lat - sp) * e]);
        flight = t;
        return t >= 1;
      };
    }
    schedule();
  }

  // Eases the map over to make room for the docked sidebar (or back).
  function setInset(px, { animate = true } = {}) {
    // Already heading there: done, unless it should be there now.
    if (px === insetTarget && (animate || !insetAnim)) return;
    insetTarget = px;
    const from = inset;
    const step = (v) => {
      // The flat map keeps the same place in the middle of the view.
      if (mode === 'flat') flat.cx += (v - inset) / 2;
      inset = v;
      if (mode === 'flat') clampFlat();
    };
    if (!animate || reducedMotion) {
      insetAnim = null;
      step(px);
      invalidate();
      return;
    }
    let t0 = 0;
    insetAnim = (now) => {
      t0 ||= now;
      const t = Math.min(1, (now - t0) / INSET_MS);
      step(from + (px - from) * easeInOut(t));
      return t >= 1;
    };
    schedule();
  }

  // Eases the map's middle into the room left by sheets over its top and
  // bottom (or back). The flat map keeps the same place in the middle.
  function setInsetY(top, bottom, { animate = true } = {}) {
    if (top === insetTTarget && bottom === insetBTarget && (animate || !insetYAnim)) return;
    insetTTarget = top;
    insetBTarget = bottom;
    const [t0v, b0v] = [insetT, insetB];
    const step = (t, b) => {
      const before = midY();
      insetT = t;
      insetB = b;
      if (mode === 'flat') {
        flat.cy += midY() - before;
        clampFlat();
      }
    };
    if (!animate || reducedMotion) {
      insetYAnim = null;
      step(top, bottom);
      invalidate();
      return;
    }
    let t0 = 0;
    insetYAnim = (now) => {
      t0 ||= now;
      const t = Math.min(1, (now - t0) / INSET_MS);
      const e = easeInOut(t);
      step(t0v + (top - t0v) * e, b0v + (bottom - b0v) * e);
      return t >= 1;
    };
    schedule();
  }

  // Shrinks the globe to the home page's size (on) or grows it back to full
  // size (off), spinning all the while. The caller clears the selection and
  // blocks input while it's on.
  // `flat` opens into Mercator instead: the little globe grows and unfolds
  // into the flat map, and folds back up and shrinks on the way home.
  function setIntro(on, { animate = true, flat = false } = {}) {
    if (on === intro) return;
    intro = on;
    hover = null;
    inertia = null;
    if (morph && !morph.intro) endMorph();
    if (morph || (on ? mode === 'flat' : flat)) {
      startMorph(on ? -1 : 1, animate, { intro: true });
      return;
    }
    spinning = !reducedMotion;
    const k0 = globe.k;
    const k1 = on ? INTRO_K : 1;
    if (!animate || reducedMotion) {
      anim = null;
      introTarget = null;
      globe.k = k1;
      invalidate();
      return;
    }
    let t0 = 0;
    introTarget = k1;
    anim = (now) => {
      t0 ||= now;
      const t = Math.min(1, (now - t0) / INTRO_MS);
      // On a log scale, like the fly-to zoom, so the growth looks even.
      globe.k = k0 * Math.pow(k1 / k0, easeInOut(t));
      if (t >= 1) introTarget = null;
      return t >= 1;
    };
    schedule();
  }

  // ---------- folding between the globe and Mercator ----------

  // Runs the fold towards Mercator (dir 1) or the globe (dir -1): between the
  // home page's little globe and the map (`intro`), or between the two views
  // of the map, each keeping its own zoom. Called again partway through the
  // same kind of fold, it turns round from where it is.
  function startMorph(dir, animate, { intro: home = false } = {}) {
    if (morph && morph.intro !== home) endMorph();
    if (!morph) {
      anim = null;
      introTarget = null;
      if (dir > 0) {
        const lon = -globe.rot[0];
        const lat = -globe.rot[1];
        // The same zoom number in both views keeps k = 1 the whole world.
        if (!home) flat.k = clamp(globe.k, flatMinK(), FLAT_MAX_K);
        centerFlatOn([lon, lat]);
        morph = { p: 0, lon, lat, globeK: home ? INTRO_K : globe.k };
      } else {
        const [lon, lat] = screenCenter() ?? [0, 0];
        const la = clamp(lat, -70, 70);
        globe.rot = [-lon, -la];
        morph = { p: 1, lon, lat: la, globeK: home ? INTRO_K : clamp(flat.k, GLOBE_MIN_K, GLOBE_MAX_K) };
      }
      morph.intro = home;
      morph.ms = home ? MORPH_MS : TOGGLE_MS;
    }
    morph.dir = dir;
    stopMotion();
    hover = null;
    if (!animate || reducedMotion) morph.p = dir > 0 ? 1 : 0;
    if (morph.p === (dir > 0 ? 1 : 0)) endMorph();
    else invalidate();
  }

  function endMorph() {
    const toFlat = morph.dir > 0;
    if (!toFlat) globe.k = morph.globeK;
    else if (morph.intro) globe.k = 1;
    spinning = !toFlat && morph.intro && !reducedMotion;
    morph = null;
    morphLanded = true;
    mode = toFlat ? 'flat' : 'globe';
    invalidate();
  }

  function renderMorph() {
    const m = getMorph();
    const p = morph.p;
    // From the home page the globe grows first and then unfolds; between the
    // views both happen together.
    const [zoomEnd, foldStart] = morph.intro ? [MORPH_ZOOM_END, MORPH_FOLD_START] : [1, 0];
    const zoom = easeInOut(clamp(p / zoomEnd, 0, 1));
    const fold = easeInOut(clamp((p - foldStart) / (1 - foldStart), 0, 1));
    const r0 = globeRadius() * morph.globeK;
    const s1 = flatBase() * flat.k;
    const L = r0 * Math.pow(s1 / r0, zoom);
    // Where the center lands on the flat map (its latitude may be clamped).
    const yFlat = flat.cy - s1 * mercY(morph.lat);
    const y = midY() + (yFlat - midY()) * fold;
    m.view({ lon: morph.lon, lat: morph.lat, scale: L, fold, x: midX(), y, width: w });
    const globeness = 1 - fold;

    // The graticule and outline belong to the globe and fade as it opens.
    if (globeness > 0) {
      ctx.globalAlpha = globeness;
      ctx.beginPath();
      m.strokeGraticule(ctx);
      ctx.strokeStyle = colors.faint;
      ctx.lineWidth = 0.5;
      ctx.stroke();
      ctx.globalAlpha = clamp(1 - fold * 2, 0, 1);
      ctx.beginPath();
      ctx.arc(midX(), y, m.radius(), 0, 2 * Math.PI);
      ctx.strokeStyle = colors.edge;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const copies = m.copies(w);
    const fill = (draw, color) => {
      ctx.beginPath();
      for (let k = -copies; k <= copies; k++) draw(k);
      ctx.fillStyle = color;
      ctx.fill();
    };

    fill((k) => m.fillLand(ctx, k), land);

    // The flat map leaves Antarctica out: it fades as soon as the globe
    // starts to open, before Mercator stretches it.
    const ice = 1 - smoothstep(0, 0.2, fold);
    if (ice > 0) {
      ctx.globalAlpha = ice;
      ctx.beginPath();
      m.fillAntarctica(ctx);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    for (const [cs, color] of paintGroups) {
      fill((k) => {
        for (const c of cs) m.fillCountry(ctx, c.index, k);
      }, color);
    }

    fill((k) => m.fillLakes(ctx, k), BG);

    const rvs = revealsNow();
    for (const rv of rvs) {
      if (!rv.lines.length) continue;
      ctx.save();
      ctx.globalAlpha = rv.alpha;
      ctx.beginPath();
      for (let k = -copies; k <= copies; k++) m.fillCountry(ctx, rv.c.index, k);
      ctx.clip();
      ctx.beginPath();
      for (let k = -copies; k <= copies; k++) {
        const pt = (Ln, i) =>
          m.point(Math.atan2(Ln.Y[i], Ln.X[i]) / RAD, Math.asin(clamp(Ln.Z[i], -1, 1)) / RAD, k);
        for (const Ln of rv.lines) trace(Ln, rv.elapsed, pt);
      }
      ctx.strokeStyle = colors.province;
      ctx.lineWidth = 1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.beginPath();
    for (let k = -copies; k <= copies; k++) m.fillDisputed(ctx, k);
    ctx.clip();
    ctx.strokeStyle = colors.hatch;
    ctx.lineCap = 'butt';
    m.strokeHatch(ctx, copies, (width) => {
      ctx.lineWidth = L * width * RAD;
      ctx.stroke();
    });
    ctx.restore();

    ctx.beginPath();
    for (let k = -copies; k <= copies; k++) m.strokeBorders(ctx, k);
    ctx.strokeStyle = BG;
    ctx.lineWidth = BORDER;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Island dots for shapes too small to see. Opening from the home page
    // they grow in, as they do when the globe grows.
    const basePx = L * RAD;
    const dots = [];
    for (const c of countries) {
      if (!c.dot) continue;
      const stretch = 1 + (1 / Math.cos(c.focus[1] * RAD) - 1) * fold;
      const size = c.size * basePx * stretch;
      if (size >= DOT_BELOW) continue;
      for (let k = -copies; k <= copies; k++) {
        const pt = m.point(c.focus[0], c.focus[1], k);
        if (pt) dots.push([c, pt[0], pt[1], size]);
      }
    }
    drawDots(dots, morph.intro ? fold : 1);

    for (const rv of rvs) {
      const spots = [];
      for (const cap of rv.capitals) {
        for (let k = -copies; k <= copies; k++) {
          const pt = m.point(cap.lon, cap.lat, k);
          if (pt) spots.push([cap, pt[0], pt[1]]);
        }
      }
      drawCapitals(rv, spots);
    }
  }

  function stopMotion() {
    spinning = false;
    anim = null;
    inertia = null;
    wheelZoom = null;
  }

  // ---------- hit testing ----------

  function hitTest(x, y, touch = false) {
    // A pointer on the dot itself always picks it. The wider margin around a
    // dot only counts over open water, so dots inside or beside a bigger
    // country (Vatican, Andorra, ...) don't steal clicks from its land.
    // In learn mode, land outside the deck isn't water: it picks nothing.
    const dot = dotAt(x, y, touch ? DOT_HIT_TIGHT_TOUCH : DOT_HIT_TIGHT);
    if (dot) return dot;
    const shape = shapeAt(x, y);
    if (shape) return pickable(shape) ? shape : null;
    return dotAt(x, y, touch ? DOT_HIT_TOUCH : DOT_HIT);
  }

  // The [lon, lat] under a screen point, or null off the globe.
  function geoAt(x, y) {
    const proj = projection();
    if (mode === 'globe' && Math.hypot(x - midX(), y - midY()) > proj.scale()) return null;
    const p = proj.invert([x, y]);
    return p && Number.isFinite(p[0]) ? [wrapLon(p[0]), p[1]] : null;
  }

  function shapeAt(x, y) {
    const p = geoAt(x, y);
    if (!p) return null;
    // Zoomed in, the detail tiles are what's drawn, so test against them.
    const i = detail.shapeAt(detailPx(), p);
    if (i !== undefined) return i < 0 ? null : countries[i];
    for (const c of countries) {
      if (inBounds(c.bounds, p) && geoContains(c.f, p)) return c;
    }
    return null;
  }

  function setHover(c, x, y) {
    if (c !== hover) {
      hover = c;
      invalidate();
    }
    onHover?.(c?.name ?? null, x, y, c?.of);
  }

  function select(c, { focus = true } = {}) {
    // Picking the place that's already selected keeps its lines and star as
    // they are rather than drawing them again. Otherwise the reveal is
    // prepared on the frame it starts, when the data is sure to be in.
    if (c !== selected) {
      // The old place's lines and star fade out rather than vanish.
      if (reveal?.t0 != null && !quiz && !reducedMotion) {
        revealState();
        leaving = { rv: reveal, t0: performance.now() };
      }
      reveal = c ? { c, t0: null } : null;
    }
    selected = c;
    onSelect?.(c?.name ?? null, !!c?.disputed, c?.of);
    if (c && focus) flyTo(c);
    invalidate();
  }

  // ---------- input ----------

  const pointers = new Map();
  let gesture = null;
  let pinch = null;
  let mouse = null; // last mouse position over the canvas, while not dragging
  let mouseMoved = false;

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

  // No dragging or zooming on the home page's globe, nor while it grows.
  const introBusy = () => intro || introTarget !== null || morph !== null;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (introBusy()) return;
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
    // Track the mouse during drags too, so hover resumes from the right spot
    // once the button is released (e.g. while inertia is still moving the map).
    if (e.pointerType === 'mouse') mouse = p;

    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse') {
        // Hover hit-tests run in frame(), at most once per frame.
        mouse = p;
        mouseMoved = true;
        schedule();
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
      const hit = hitTest(x, y, e.pointerType !== 'mouse');
      if (quiz) {
        if (hit) quiz.onPick?.(hit.name);
        return;
      }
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
    if (e.pointerType !== 'mouse') return;
    mouse = null;
    if (!pointers.size) setHover(null);
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (introBusy()) return;
      const easing = wheelZoom;
      stopMotion();
      // Sideways trackpad scrolls (and shift+wheel) pan the map horizontally.
      // Go by the dominant axis so a slightly diagonal swipe doesn't also zoom.
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? w : 1;
        pan(-e.deltaX * px, 0);
        return;
      }
      // Trackpad pinches arrive as ctrl+wheel with small deltas.
      const unit = e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.0015;
      const at = local(e);
      // A trackpad sends a stream of small steps, which already move
      // smoothly; a mouse wheel's notches (a 14% jump each) are eased in,
      // and a notch while one is easing adds to where it's heading.
      const notch = e.deltaMode !== 0 || (!e.ctrlKey && Math.abs(e.deltaY) >= WHEEL_NOTCH);
      if (!notch || reducedMotion) {
        zoomTo(currentK() * Math.exp(-e.deltaY * unit), at);
        return;
      }
      const from = easing ? easing.to : Math.log(currentK());
      const [lo, hi] = mode === 'globe' ? [GLOBE_MIN_K, GLOBE_MAX_K] : [flatMinK(), FLAT_MAX_K];
      const k = clamp(zoomLimit(Math.exp(from - e.deltaY * unit), at), lo, hi);
      wheelZoom = { to: Math.log(k), at };
      schedule();
    },
    { passive: false },
  );

  // ---------- size ----------

  function resize() {
    const center = flatReady && mode === 'flat' ? screenCenter() : null;
    const r = canvas.getBoundingClientRect();
    w = r.width;
    h = r.height;
    dpr = Math.min(window.devicePixelRatio || 1, dprMax);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    under.width = canvas.width;
    under.height = canvas.height;
    gl?.resize(canvas.width, canvas.height);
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
    const selectedFill = mix(hex, '#ffffff', 0.72);
    colors = {
      accent: hex,
      hover: mix(hex, '#ffffff', 0.38),
      selected: selectedFill,
      province: mix(selectedFill, BG, 0.42),
      wrong: '#e8817a',
      gray: '#6f7570',
      // How well a place is known, from the gray of the unseen to the accent.
      ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`tint${i}`, mix('#5d635e', hex, i === 0 ? 0 : 0.2 + 0.16 * i)])),
      out: '#2a2e2b',
      star: '#facc15',
      starEdge: BG,
      label: '#ffffff',
      faint: rgba(hex, 0.07),
      edge: rgba(hex, 0.22),
      hatch: mix(hex, BG, 0.55),
    };
    invalidate();
  }

  // Switching views folds the globe out into Mercator, or Mercator back up
  // into the globe.
  function setMode(next, { animate = true } = {}) {
    const dir = next === 'flat' ? 1 : -1;
    // Partway through a switch, turn it round.
    if (morph && !morph.intro) return startMorph(dir, animate);
    if (morph) endMorph();
    if (next === mode) return;
    startMorph(dir, animate);
  }


  // The flat map's detail tiles (their paths and GPU buffers) are built the
  // first time they're drawn, which made the first fold into it stall as it
  // landed. While the globe is up and the page is idle, the flat map is drawn
  // once out of sight, a third of the world at a time, so they're ready.
  function warmFlat(lons) {
    if (!lons.length || mode !== 'globe') return;
    if (morph || pointers.size || anim || inertia || !(w > 0)) {
      setTimeout(() => whenIdle(() => warmFlat(lons)), 500);
      return;
    }
    const saved = { cx: flat.cx, cy: flat.cy, k: flat.k };
    flat.k = clamp(globe.k, flatMinK(), FLAT_MAX_K);
    centerFlatOn([lons[0], 20]);
    glPass = gl?.ok ? 'under' : null;
    drawView(underCtx);
    glPass = null;
    Object.assign(flat, saved);
    whenIdle(() => warmFlat(lons.slice(1)));
  }

  setAccent(accent);
  schedule();
  whenIdle(() => {
    if (mode === 'globe') flatGeometry();
    else getGlobe();
    getMorph();
    // Once the tiles the globe shows have had time to arrive.
    setTimeout(() => whenIdle(() => warmFlat([-100, 20, 140])), 1500);
  });

  return {
    setAccent,
    setMode,
    setInset,
    setInsetY,
    setIntro,
    clearSelection: () => select(null),
    // null turns learn mode off; otherwise { only, tint, onPick, wrong }.
    // `only` is a Set of the names in play: the rest of the world is dimmed.
    // `tint` maps a name to how well it's known, 0 to 1, shown as gray up to
    // the accent color. With `onPick` a tap on one of `only` is an answer
    // (null still lets them be hovered, for a pick that's ignored); without
    // the key at all the map can't be picked from, only looked at.
    setQuiz(q) {
      quiz = q;
      wrong = (q?.wrong && countries.find((x) => x.name === q.wrong)) || null;
      if (hover && !pickable(hover)) hover = null;
      invalidate();
    },
    // Swings round to the middle of a group of places (a continent), at the
    // default zoom, or with `fit` at whatever zoom fits their main landmasses
    // (never further out than the default). Without `animate` it's just there.
    lookAt(names, { animate = true, fit = false } = {}) {
      const set = new Set(names);
      const group = countries.filter((c) => set.has(c.name));
      let x = 0;
      let y = 0;
      let z = 0;
      for (const c of group) {
        const [lon, lat] = c.focus;
        x += Math.cos(lat * RAD) * Math.cos(lon * RAD);
        y += Math.cos(lat * RAD) * Math.sin(lon * RAD);
        z += Math.sin(lat * RAD);
      }
      if (!x && !y && !z) return;
      stopMotion();
      const center = [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
      const k = fit ? fitExtent(reach(center, group.map(mainRing)), 0.9) : mode === 'globe' ? 1 : flatMinK();
      flyToPoint(center, k, { soft: true, exact: fit, instant: !animate });
    },
    // A gentle move to a place, without selecting it. `close` zooms in on it
    // too (see closeK), and then `below` puts it that many pixels under the
    // middle of the view, clear of anything over the top of the map. `fast`
    // skips the gentle easing.
    flyToName(name, { close = false, below = 0, fast = false } = {}) {
      const c = countries.find((x) => x.name === name);
      if (!c) return;
      stopMotion();
      if (!close) return flyToPoint(c.focus, fitK(c), { soft: !fast });
      const k = closeK(c);
      let [lon, lat] = c.focus;
      if (below > 0) {
        if (mode === 'globe') {
          const r = radiusFor(w - insetTarget, viewHTarget()) * k;
          lat = clamp(lat + Math.asin(Math.min(1, below / r)) / RAD, -89, 89);
        } else {
          const y = mercY(clamp(lat, -80, 80)) + below / (flatBase() * k);
          lat = clamp((2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD, -80, 80);
        }
      }
      flyToPoint([lon, lat], k, { soft: !fast, exact: true });
    },
    // Eases back out to the default zoom, wherever the map is looking.
    zoomOut() {
      const center = mode === 'globe' ? [-globe.rot[0], -globe.rot[1]] : screenCenter();
      if (!center) return;
      stopMotion();
      flyToPoint(center, mode === 'globe' ? 1 : flatMinK(), { soft: true });
    },
    // Province lines and capitals (admin.json); a selection made before they
    // arrived reveals them now.
    setAdmin(data) {
      admin = data;
      schedule();
    },
    list: () => countries.map(({ name, disputed, of, other }) => ({ name, disputed, of, other })),
    // `focus: false` highlights it without moving the map.
    selectByName(name, { focus = true } = {}) {
      const c = countries.find((x) => x.name === name);
      if (!c) return;
      // Picking from the list stops the spin, just like clicking the map does.
      stopMotion();
      select(c, { focus });
    },
  };
}
