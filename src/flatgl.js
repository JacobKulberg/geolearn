// The flat map's filled areas (land, painted places, lakes) drawn with WebGL
// on a canvas under the 2D one, which keeps the lines, hatching and dots.
//
// Filling detailed coastlines is what costs most per frame: in a 2D canvas
// rasterized on the CPU (Firefox's, for one) the whole map took ~10 ms,
// whatever the number of points. On the GPU it's well under a millisecond.
//
// Shapes are filled the classic stencil-then-cover way, so they need no
// triangulation: each ring is drawn as a fan of triangles from its first
// point, counting windings into the stencil buffer (up for one facing, down
// for the other), and then a full-screen quad paints wherever the count isn't
// zero and clears it for the next fill. That is the nonzero rule, as in the
// 2D canvas. Edges are antialiased by multisampling.

const VS = `#version 300 es
in vec2 p;
uniform vec4 m;
void main() { gl_Position = vec4(p * m.xy + m.zw, 0.0, 1.0); }`;
const FS = `#version 300 es
precision mediump float;
uniform vec4 c;
out vec4 o;
void main() { o = c; }`;
const VS_TEX = `#version 300 es
in vec2 p;
out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
const FS_TEX = `#version 300 es
precision mediump float;
uniform sampler2D t;
uniform float a;
in vec2 uv;
out vec4 o;
void main() { o = vec4(texture(t, uv).rgb, a); }`;

// GPU buffers kept for this many tiles, the least recently drawn dropped.
const KEEP_BUFFERS = 600;
const MAX_SAMPLES = 8;

// Fan triangles for a tile's shapes and lakes, in its own map space (as its
// Path2Ds): { verts, land: vertex count of all shapes, shapes: index →
// [first, count], lakes: [first, count] }. `point(r, i, xy)` puts ring r's
// i-th point, projected, into xy.
export function buildFan(shapes, lakes, point) {
  let tris = 0;
  for (const { rings } of shapes) for (const r of rings) tris += Math.max(0, r.length / 2 - 2);
  for (const r of lakes) tris += Math.max(0, r.length / 2 - 2);
  const verts = new Float32Array(tris * 6);
  let o = 0;
  const xy = [0, 0];
  const fan = (r) => {
    const n = r.length / 2;
    if (n < 3) return;
    point(r, 0, xy);
    const x0 = xy[0];
    const y0 = xy[1];
    point(r, 1, xy);
    let px = xy[0];
    let py = xy[1];
    for (let i = 2; i < n; i++) {
      point(r, i, xy);
      verts[o++] = x0;
      verts[o++] = y0;
      verts[o++] = px;
      verts[o++] = py;
      verts[o++] = px = xy[0];
      verts[o++] = py = xy[1];
    }
  };
  const byShape = new Map();
  for (const { i, rings } of shapes) {
    const first = o / 2;
    for (const r of rings) fan(r);
    if (i >= 0) byShape.set(i, [first, o / 2 - first]);
  }
  const land = o / 2;
  for (const r of lakes) fan(r);
  return { verts, land, shapes: byShape, lakes: [land, o / 2 - land] };
}

// null where WebGL2 isn't available.
export function createFlatGL(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;
  let lost = false;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
  });

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
  }
  const fill = program(VS, FS);
  const tex = program(VS_TEX, FS_TEX);
  if (!fill || !tex) return null;
  const uM = gl.getUniformLocation(fill, 'm');
  const uC = gl.getUniformLocation(fill, 'c');
  const uT = gl.getUniformLocation(tex, 't');
  const uA = gl.getUniformLocation(tex, 'a');

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.enableVertexAttribArray(0);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

  const samples = Math.max(0, Math.min(MAX_SAMPLES, gl.getParameter(gl.MAX_SAMPLES)));
  let W = 0;
  let H = 0;
  // Multisampled color + stencil to draw into: one for the frame, one for
  // the level fading out (see present()); and plain textures they are
  // resolved into to be drawn to the screen.
  const targets = { main: null, under: null };
  const resolved = { main: null, under: null };

  function msaa() {
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const color = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, W, H);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    const ds = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, ds);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH24_STENCIL8, W, H);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, ds);
    return { fb, rbs: [color, ds] };
  }
  function drop(t) {
    if (!t) return;
    gl.deleteFramebuffer(t.fb);
    for (const rb of t.rbs) gl.deleteRenderbuffer(rb);
    if (t.tex) gl.deleteTexture(t.tex);
  }

  function resize(w, h) {
    if (lost || (w === W && h === H)) return;
    W = canvas.width = w;
    H = canvas.height = h;
    for (const k of ['main', 'under']) {
      drop(targets[k]);
      drop(resolved[k]);
      // 'under' is made the first time a level fades.
      targets[k] = resolved[k] = null;
    }
    targets.main = msaa();
    resolved.main = texture();
  }

  function texture() {
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { fb, rbs: [], tex: t };
  }

  const buffers = new Map(); // fan → { buf, bytes }
  function bufferOf(fan) {
    let b = buffers.get(fan);
    if (b) {
      buffers.delete(fan);
    } else {
      b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, fan.verts, gl.STATIC_DRAW);
      if (buffers.size >= KEEP_BUFFERS) {
        const [old, ob] = buffers.entries().next().value;
        buffers.delete(old);
        gl.deleteBuffer(ob);
      }
    }
    buffers.set(fan, b);
    return b;
  }

  // Starts drawing into `which` ('main' or 'under'), cleared to `bg` [r, g, b].
  function begin(which, bg) {
    if (which === 'under' && !targets.under) {
      targets.under = msaa();
      resolved.under = texture();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets[which].fb);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.clearColor(bg[0] / 255, bg[1] / 255, bg[2] / 255, 1);
    gl.clearStencil(0);
    gl.stencilMask(0xff);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.useProgram(fill);
    gl.bindVertexArray(vao);
  }

  // Fills the union of `items` with `rgb`. Each item is [fan, first, count,
  // s, e, f]: its points map to CSS pixels x' = s·x + e, y' = s·y + f on a
  // w × h screen.
  function fillItems(items, rgb, w, h) {
    if (!items.length) return;
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 0, 0xff);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
    let bound = null;
    for (const [fan, first, count, s, e, f] of items) {
      if (!count) continue;
      const b = bufferOf(fan);
      if (b !== bound) {
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        bound = b;
      }
      gl.uniform4f(uM, (2 * s) / w, (-2 * s) / h, (2 * e) / w - 1, 1 - (2 * f) / h);
      gl.drawArrays(gl.TRIANGLES, first, count);
    }
    gl.colorMask(true, true, true, true);
    gl.stencilFunc(gl.NOTEQUAL, 0, 0xff);
    gl.stencilOp(gl.ZERO, gl.ZERO, gl.ZERO);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.uniform4f(uM, 1, 1, 0, 0);
    gl.uniform4f(uC, rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disable(gl.STENCIL_TEST);
  }

  // Puts the frame on screen, with the 'under' drawing over it at `alpha`
  // (null when no level is fading out). Each is resolved from multisamples
  // into its texture, which is then drawn to the screen (a multisampled
  // buffer can't be blitted straight to it unless their formats match).
  function present(alpha) {
    const layers = alpha != null && targets.under ? ['main', 'under'] : ['main'];
    for (const k of layers) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets[k].fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved[k].fb);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(uT, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const k of layers) {
      if (k === 'under') {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.bindTexture(gl.TEXTURE_2D, resolved[k].tex);
      gl.uniform1f(uA, k === 'under' ? alpha : 1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    gl.disable(gl.BLEND);
  }

  return {
    get ok() {
      return !lost && !gl.isContextLost();
    },
    resize,
    begin,
    fill: fillItems,
    present,
  };
}
