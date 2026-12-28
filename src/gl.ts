/**
 * WebGL2 charting painter + Canvas2D fallback.
 *
 * Every frame batches three GPU primitives in submission order:
 * - `BOX`: instanced SDF rounded rectangles (candles, wicks, gridlines, dots, rings, rotated strokes)
 * - `BAND`: triangle-strip shaded quantile/indicator bands
 * - `THREAD`: procedural `gl_VertexID` Monte Carlo path renderer backed by R32F textures and cached offscreen FBOs
 */
import { clamp } from "./motion.ts";

const HEAD = "#version 300 es\nprecision highp float;\n";
const PLACE = "uniform vec2 view; vec4 place(vec2 q) { return vec4(q.x / view.x * 2.0 - 1.0, 1.0 - q.y / view.y * 2.0, 0.0, 1.0); }\n";

const BOX = {
  vert: `${HEAD}${PLACE}
layout(location=0) in vec2 corner;
layout(location=1) in vec4 at;     // centre, half size
layout(location=2) in vec4 how;    // corner radius, line width (0 is filled), cos, sin
layout(location=3) in vec4 tint;
out vec2 p; flat out vec2 h; flat out vec2 s; flat out vec4 c;
void main() {
  vec2 grow = at.zw + 1.0;
  p = corner * grow; h = at.zw; s = how.xy; c = tint;
  gl_Position = place(at.xy + vec2(p.x * how.z - p.y * how.w, p.x * how.w + p.y * how.z));
}`,
  frag: `${HEAD}
in vec2 p; flat in vec2 h; flat in vec2 s; flat in vec4 c;
uniform float dpr;
out vec4 o;
void main() {
  vec2 q = abs(p) - h + s.x;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - s.x;
  if (s.y > 0.0) d = abs(d + s.y * 0.5) - s.y * 0.5;
  float a = clamp(0.5 - d * dpr, 0.0, 1.0) * c.a;
  o = vec4(c.rgb * a, a);
}`,
};

/** Subdivisions for step 0 of every Monte Carlo thread so paths open cleanly along sqrt(t). */
export const OPENS = 16;
const TINT_SLOTS = 5;

const BAND = {
  vert: `${HEAD}${PLACE}
layout(location=0) in vec2 at;
layout(location=1) in vec4 tint;
out vec4 c;
void main() { c = tint; gl_Position = place(at); }`,
  frag: `${HEAD}in vec4 c; out vec4 o; void main() { o = vec4(c.rgb * c.a, c.a); }`,
};

const THREAD = {
  vert: `${HEAD}${PLACE}
uniform highp sampler2D moves, was;
uniform highp usampler2D marks;
uniform ivec2 part;                // first segment drawn, and count
uniform float dpr, turn, wide, logs;
uniform vec4 frame;                // origin xy, pixels per step, pixels per 1%
uniform vec4 tints[${TINT_SLOTS}];
uniform highp uvec4 litIds[128];
uniform int litOn;
uniform vec4 litTint;
out float side; flat out float thick; out vec4 c;
vec3 knot(int who, int j) {
  float root = min(float(j) / ${OPENS}.0, 1.0);
  int maxStep = max(textureSize(moves, 0).x - 1, 0);
  ivec2 at = ivec2(clamp(j - ${OPENS}, 0, maxStep), who);
  float m = mix(texelFetch(was, at, 0).r, texelFetch(moves, at, 0).r, turn) * root;
  float yv = logs > 0.5 ? log(max(1e-6, 1.0 + m / 100.0)) * 100.0 : m;
  return vec3(root * root + float(at.x), yv, root);
}
void main() {
  int piece = gl_VertexID / 6, z = gl_VertexID % 6;
  vec2 corner = vec2(z == 1 || z > 3 ? 1.0 : -1.0, z == 2 || z == 3 || z == 5 ? 1.0 : -1.0);
  int rawWho = piece / part.y, k = part.x + piece % part.y;
  int who = rawWho;
  if (litOn != 0) {
    int slot = rawWho >> 1;
    uvec4 quad = litIds[slot >> 2];
    int lane = slot & 3;
    uint word = lane == 0 ? quad.x : lane == 1 ? quad.y : lane == 2 ? quad.z : quad.w;
    who = int((rawWho & 1) == 0 ? (word & 0xffffu) : (word >> 16u));
  }
  vec3 a = knot(who, k), b = knot(who, k + 1);
  vec2 from = frame.xy + a.xy * vec2(frame.z, -frame.w);
  vec2 to = frame.xy + b.xy * vec2(frame.z, -frame.w);
  float lean = (to.y - from.y) / max(to.x - from.x, 0.001);
  thick = wide * 0.5;
  side = corner.y * (thick + 1.0 / dpr);
  vec2 q = corner.x < 0.0 ? from : to;
  q.y += side * sqrt(1.0 + lean * lean);
  int markIdx = clamp(int(texelFetch(marks, ivec2(who, 0), 0).r), 0, ${TINT_SLOTS - 1});
  c = litOn != 0 ? litTint : tints[markIdx];
  if (k < ${OPENS}) {
    // Compensate vertical density near the shared origin so converging paths do not flare.
    float next = (knot(who, ${OPENS + 1}).y - knot(who, ${OPENS}).y) * frame.w / max(frame.z, 0.001);
    float even = min(c.a * sqrt((1.0 + next * next) / (1.0 + lean * lean)), max(c.a, 0.2));
    c.a = even * (corner.x < 0.0 ? a.z : b.z);
  }
  gl_Position = place(q);
}`,
  frag: `${HEAD}
in float side; flat in float thick; in vec4 c;
uniform float dpr;
out vec4 o;
void main() {
  float a = clamp(0.5 - (abs(side) - thick) * dpr, 0.0, 1.0) * c.a;
  o = vec4(c.rgb * a, a);
}`,
};

const PICTURE = {
  vert: `${HEAD}${PLACE}
layout(location=0) in vec2 corner;
uniform vec4 at;
out vec2 uv;
void main() { uv = corner * 0.5 + 0.5; gl_Position = place(at.xy + uv * at.zw); uv.y = 1.0 - uv.y; }`,
  frag: `${HEAD}in vec2 uv; uniform sampler2D picture; uniform float fade; out vec4 o; void main() { o = texture(picture, uv) * fade; }`,
};

const SPARE = 40;
const ASIDE = 256;
const MOST = 12;
const SEEN = 0.25;
const BOXES = 9;
const POINTS = 3;

export type Rgb = readonly [number, number, number];
export const rgb = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const pieces = (first: number, many: number): [from: number, many: number] =>
  first ? [first + OPENS - 1, many] : [0, many + OPENS - 1];

const packed = (c: Rgb, a: number) =>
  ((Math.round(Math.min(1, Math.max(0, a)) * 255) << 24) | ((c[2] & 255) << 16) | ((c[1] & 255) << 8) | (c[0] & 255)) >>> 0;

export type Rect = readonly [x: number, y: number, w: number, h: number];

/** GPU-resident Monte Carlo path buffer. Re-uploaded only when `turn` or `marked` increments. */
export interface Threads {
  moves: Float32Array;
  was: Float32Array | null;
  steps: number;
  marks: Uint8Array;
  turn: number;
  marked: number;
}

export interface Laid {
  x: number;
  y: number;
  step: number;
  percent: number;
  log: boolean;
  turn: number;
  width: number;
  tints: ReadonlyArray<readonly [Rgb, number]>;
  fade: number;
  dim?: number;
  lit?: ReadonlyArray<{ ids: Uint16Array; tint: readonly [Rgb, number] }>;
  settling?: boolean;
}

export interface PainterStats {
  backend: "webgl2" | "2d";
  fboBakes: number;
  fboBlits: number;
  heldFbos: number;
}

export interface Paint {
  readonly backend: "webgl2" | "2d";
  stats(): PainterStats;
  size(w: number, h: number, dpr: number, still?: boolean): void;
  close(): void;
  begin(): void;
  end(): void;
  clip(rect: Rect | null): void;
  box(x0: number, y0: number, x1: number, y1: number, c: Rgb, a?: number): void;
  dot(x: number, y: number, r: number, c: Rgb, a?: number): void;
  ring(x: number, y: number, r: number, line: number, c: Rgb, a?: number): void;
  stroke(x0: number, y0: number, x1: number, y1: number, width: number, c: Rgb, a?: number): void;
  band(x: ArrayLike<number>, top: ArrayLike<number>, low: ArrayLike<number>, c: Rgb, a: number): void;
  threads(t: Threads, at: Laid): void;
}

export const density = () => Math.min(3, globalThis.devicePixelRatio || 1);
const GROWS = 256;

/**
 * Quantized canvas sizing (`256px` quanta) that grows immediately during layout drags
 * and shrinks only once `still = true`, preventing WebKit/Safari blank flashes on resize.
 */
export function roomy(canvas: HTMLCanvasElement, w: number, h: number, dpr: number, still = false) {
  const safeDpr = Math.max(0.5, Number.isFinite(dpr) ? dpr : 1);
  const enough = (has: number, points: number) => {
    const px = Math.max(1, Math.ceil(Math.max(1, points) * safeDpr));
    const takes = Math.max(GROWS, Math.ceil(px / GROWS) * GROWS);
    return px > has ? takes : still ? Math.min(has, takes) : has;
  };
  const [wide, tall] = [enough(canvas.width, w), enough(canvas.height, h)];
  if (wide !== canvas.width || tall !== canvas.height) [canvas.width, canvas.height] = [wide, tall];
  [canvas.style.width, canvas.style.height] = [`${wide / safeDpr}px`, `${tall / safeDpr}px`];
}

export interface PainterOptions {
  mode?: "auto" | "webgl2" | "2d";
  onRestored?: () => void;
}

/**
 * Creates a WebGL2 painter when available (or forced via `mode: "webgl2"`), falling back to
 * the equivalent Canvas2D `Plain` painter when WebGL2 is unavailable or `mode: "2d"` is requested.
 */
export function painter(canvas: HTMLCanvasElement, onRestoredOrOpts?: (() => void) | PainterOptions): Paint {
  const opts: PainterOptions = typeof onRestoredOrOpts === "function" ? { onRestored: onRestoredOrOpts } : (onRestoredOrOpts ?? {});
  const mode = opts.mode ?? "auto";
  if (mode !== "2d") {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: "high-performance",
    });
    if (gl) return new Painter(canvas, gl, opts.onRestored);
    if (mode === "webgl2") throw new Error("WebGL2 context unavailable");
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  return new Plain(canvas, ctx);
}

type Part =
  | { kind: "box" | "band"; from: number; count: number; clip: Rect | null }
  | { kind: "threads"; t: Threads; at: Laid; clip: Rect | null };

interface Program {
  it: WebGLProgram;
  vao: WebGLVertexArrayObject;
  at: (name: string) => WebGLUniformLocation | null;
}

interface OnCard {
  moves: WebGLTexture;
  was: WebGLTexture;
  marks: WebGLTexture;
  turn: number;
  marked: number;
  seen: number;
  frame: WebGLFramebuffer;
  picture: WebGLTexture;
  of: string;
  base: string;
  w: number;
  h: number;
  into: number;
  all: number;
  from: number;
  step: number;
  percent: number;
}

class Heap {
  f = new Float32Array(1 << 15);
  tint = new Uint32Array(this.f.buffer);
  n = 0;
  room = 0;
  constructor(readonly each: number) {}
  next(): number {
    const i = this.n * this.each;
    if (i + this.each > this.f.length) {
      const more = new Float32Array(this.f.length * 2);
      more.set(this.f);
      this.f = more;
      this.tint = new Uint32Array(more.buffer);
    }
    this.n++;
    return i;
  }
}

function packTints(tints: ReadonlyArray<readonly [Rgb, number]>, out: Float32Array) {
  out.fill(0);
  const count = Math.min(TINT_SLOTS, tints.length);
  for (let i = 0; i < count; i++) {
    const [col, a] = tints[i]!;
    const off = i * 4;
    out[off] = col[0] / 255;
    out[off + 1] = col[1] / 255;
    out[off + 2] = col[2] / 255;
    out[off + 3] = clamp(a);
  }
}

class Painter implements Paint {
  readonly backend = "webgl2" as const;
  private boxes = new Heap(BOXES);
  private points = new Heap(POINTS);
  private parts: Part[] = [];
  private inside: Rect | null = null;
  private programs?: Record<"box" | "band" | "threads" | "picture", Program>;
  private bufs?: Record<"box" | "band" | "corners", WebGLBuffer>;
  private held = new Map<Threads, OnCard>();
  private most = 0;
  private frame = 0;
  private fboBakes = 0;
  private fboBlits = 0;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private litPack = new Uint32Array(512);
  private tintPack = new Float32Array(TINT_SLOTS * 4);
  private off = new AbortController();

  constructor(
    private canvas: HTMLCanvasElement,
    private gl: WebGL2RenderingContext,
    onRestored?: () => void,
  ) {
    const { signal } = this.off;
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault(), { signal });
    const back = () => {
      this.ready();
      this.end();
      onRestored?.();
    };
    canvas.addEventListener("webglcontextrestored", back, { signal });
    this.ready();
  }

  stats(): PainterStats {
    return {
      backend: "webgl2",
      fboBakes: this.fboBakes,
      fboBlits: this.fboBlits,
      heldFbos: this.held.size,
    };
  }

  private get gone() {
    return this.off.signal.aborted || this.gl.isContextLost();
  }

  private program({ vert, frag }: { vert: string; frag: string }): Program {
    const { gl } = this;
    const it = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vert],
      [gl.FRAGMENT_SHADER, frag],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      gl.attachShader(it, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(it);
    if (!gl.getProgramParameter(it, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(it) ?? "link");
    const known = new Map<string, WebGLUniformLocation | null>();
    const at = (name: string) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(it, name));
      return known.get(name)!;
    };
    return { it, vao: gl.createVertexArray()!, at };
  }

  private ready() {
    this.held.clear();
    this.boxes.room = this.points.room = 0;
    if (this.gone) return;
    try {
      this.make();
    } catch (e) {
      if (!this.gone) throw e;
    }
  }

  private make() {
    const { gl } = this;
    this.most = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.programs = { box: this.program(BOX), band: this.program(BAND), threads: this.program(THREAD), picture: this.program(PICTURE) };
    this.bufs = { box: gl.createBuffer()!, band: gl.createBuffer()!, corners: gl.createBuffer()! };
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    for (const p of [this.programs.box, this.programs.picture]) {
      gl.bindVertexArray(p.vao);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(this.programs.box.vao);
    for (const i of [1, 2, 3]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(this.programs.band.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.band);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, POINTS * 4, 0);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, POINTS * 4, 8);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  size(w: number, h: number, dpr: number, still = false) {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.dpr = Math.max(0.5, dpr);
    roomy(this.canvas, this.w, this.h, this.dpr, still);
  }

  close() {
    const { gl, gone } = this;
    this.off.abort();
    this.parts = [];
    if (gone) return;
    for (const t of [...this.held.keys()]) this.drop(t);
    if (this.programs) {
      for (const { it, vao } of Object.values(this.programs)) {
        gl.deleteProgram(it);
        gl.deleteVertexArray(vao);
      }
      this.programs = undefined;
    }
    if (this.bufs) {
      for (const b of Object.values(this.bufs)) gl.deleteBuffer(b);
      this.bufs = undefined;
    }
    // Only force context loss when the canvas has been removed from the DOM;
    // hidden-but-connected canvases can safely reinitialize a new Painter later.
    if (!this.canvas.isConnected) gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private drop(t: Threads) {
    const { gl } = this;
    const hit = this.held.get(t);
    if (!hit) return;
    for (const x of [hit.moves, hit.was, hit.marks, hit.picture]) gl.deleteTexture(x);
    gl.deleteFramebuffer(hit.frame);
    this.held.delete(t);
  }

  begin() {
    this.boxes.n = this.points.n = 0;
    this.parts = [];
    this.inside = null;
    this.frame++;
  }

  clip(rect: Rect | null) {
    this.inside = rect;
  }

  private put(x: number, y: number, hw: number, hh: number, r: number, line: number, cos: number, sin: number, c: Rgb, a: number) {
    if (a <= 0.004 || !(hw > 0) || !(hh > 0)) return;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(hw) || !Number.isFinite(hh)) return;
    const { boxes } = this;
    this.more("box", boxes.n).count++;
    const i = boxes.next();
    const d = boxes.f;
    d[i] = x;
    d[i + 1] = y;
    d[i + 2] = hw;
    d[i + 3] = hh;
    d[i + 4] = r;
    d[i + 5] = line;
    d[i + 6] = cos;
    d[i + 7] = sin;
    boxes.tint[i + 8] = packed(c, a);
  }

  private more(kind: "box" | "band", from: number): { count: number } {
    const last = this.parts.at(-1);
    if (kind === "box" && last?.kind === "box" && last.clip === this.inside) return last;
    const part = { kind, from, count: 0, clip: this.inside };
    this.parts.push(part);
    return part;
  }

  box(x0: number, y0: number, x1: number, y1: number, c: Rgb, a = 1) {
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
    const { x, y, w, h } = whole(x0, y0, x1, y1, this.dpr);
    this.put(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, 1, 0, c, a);
  }

  dot(x: number, y: number, r: number, c: Rgb, a = 1) {
    this.put(x, y, r, r, r, 0, 1, 0, c, a);
  }

  ring(x: number, y: number, r: number, line: number, c: Rgb, a = 1) {
    this.put(x, y, r, r, r, line, 1, 0, c, a);
  }

  stroke(x0: number, y0: number, x1: number, y1: number, width: number, c: Rgb, a = 1) {
    if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (!(len >= 0.01)) return;
    this.put((x0 + x1) / 2, (y0 + y1) / 2, len / 2 + width / 2, width / 2, width / 2, 0, dx / len, dy / len, c, a);
  }

  band(x: ArrayLike<number>, top: ArrayLike<number>, low: ArrayLike<number>, c: Rgb, a: number) {
    const n = Math.min(x.length, top.length, low.length);
    if (n < 2 || a <= 0.004) return;
    const tint = packed(c, a);
    let part: { count: number } | null = null;
    for (let i = 0; i < n; i++) {
      const xi = x[i]!;
      const yi0 = top[i]!;
      const yi1 = low[i]!;
      if (!Number.isFinite(xi) || !Number.isFinite(yi0) || !Number.isFinite(yi1)) {
        part = null;
        continue;
      }
      if (!part) part = this.more("band", this.points.n);
      for (const y of [yi0, yi1]) {
        const at = this.points.next();
        this.points.f[at] = xi;
        this.points.f[at + 1] = y;
        this.points.tint[at + 2] = tint;
        part.count++;
      }
    }
  }

  threads(t: Threads, at: Laid) {
    if (!validThreads(t, at)) return;
    this.parts.push({ kind: "threads", t, at, clip: this.inside });
    const h = this.held.get(t);
    if (!h) return;
    h.seen = this.frame;
    this.held.delete(t);
    this.held.set(t, h);
  }

  end() {
    if (this.gone || !this.programs || !this.bufs) return;
    const { gl, canvas, dpr: k } = this;
    const tall = Math.round(this.h * k);
    this.send(this.bufs.box, this.boxes);
    this.send(this.bufs.band, this.points);
    gl.disable(gl.SCISSOR_TEST);
    const fullRect: Rect = [0, 0, this.w, this.h];
    for (const p of this.parts) if (p.kind === "threads") this.weave(p.t, p.at, p.clip ?? fullRect);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, canvas.height - tall, Math.round(this.w * k), tall);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const p of this.parts) {
      if (p.clip) {
        const [x, y, w, h] = p.clip;
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(Math.round(x * k), Math.round(canvas.height - (y + h) * k), Math.round(w * k), Math.round(h * k));
      } else {
        gl.disable(gl.SCISSOR_TEST);
      }
      if (p.kind === "threads") {
        this.lay(p.t, p.at, p.clip);
      } else if (p.kind === "band") {
        if (p.count >= 4) {
          this.use(this.programs.band);
          gl.drawArrays(gl.TRIANGLE_STRIP, p.from, p.count);
        }
      } else {
        this.use(this.programs.box);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.box);
        const o = p.from * BOXES * 4;
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, BOXES * 4, o);
        gl.vertexAttribPointer(2, 4, gl.FLOAT, false, BOXES * 4, o + 16);
        gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, BOXES * 4, o + 32);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, p.count);
      }
    }
  }

  private send(buf: WebGLBuffer, heap: Heap) {
    const { gl } = this;
    if (!heap.n) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    if (heap.room < heap.n) {
      heap.room = Math.ceil(heap.n * 1.5);
      gl.bufferData(gl.ARRAY_BUFFER, heap.room * heap.each * 4, gl.DYNAMIC_DRAW);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, heap.f, 0, heap.n * heap.each);
  }

  private use(p: Program, w = this.w, h = this.h) {
    const { gl } = this;
    gl.useProgram(p.it);
    gl.bindVertexArray(p.vao);
    gl.uniform2f(p.at("view"), w, h);
    gl.uniform1f(p.at("dpr"), this.dpr);
  }

  private lay(t: Threads, at: Laid, clip: Rect | null) {
    const { gl, dpr: k } = this;
    const h = this.held.get(t);
    if (!h || !this.programs) return;
    const p = this.programs.picture;
    this.use(p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, h.picture);
    gl.uniform1i(p.at("picture"), 0);
    const sx = at.settling && h.step > 0 ? at.step / h.step : 1;
    const sy = at.settling && h.percent > 0 ? at.percent / h.percent : 1;
    const exact = Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4;
    const [x, y, w, tall] = exact
      ? [(Math.round(at.x * k) + h.into) / k, Math.round((at.y - h.from) * k) / k, h.w / k, h.h / k]
      : [at.x + (h.into / k) * sx, at.y - h.from * sy, (h.w / k) * sx, (h.h / k) * sy];
    gl.uniform4f(p.at("at"), x, y, w, tall);
    gl.uniform1f(p.at("fade"), at.fade * (at.dim ?? 1));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.fboBlits++;
    if (!at.lit?.length) return;
    const groups = at.lit.filter((g) => g.ids.length > 0 && g.tint[1] * at.fade > 0.004);
    if (!groups.length) return;
    const first = clip ? clamp(Math.floor((clip[0] - at.x) / at.step), 0, t.steps) : 0;
    const end = clip ? clamp(Math.ceil((clip[0] + clip[2] - at.x) / at.step), first, t.steps) : t.steps;
    if (end <= first) return;
    const [from, many] = pieces(first, end - first);
    const tp = this.programs.threads;
    this.use(tp);
    [h.moves, h.was, h.marks].forEach((tex, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    });
    gl.uniform1i(tp.at("moves"), 0);
    gl.uniform1i(tp.at("was"), 1);
    gl.uniform1i(tp.at("marks"), 2);
    gl.uniform2i(tp.at("part"), from, many);
    gl.uniform1f(tp.at("turn"), t.was ? at.turn : 1);
    gl.uniform1f(tp.at("wide"), at.width);
    gl.uniform1f(tp.at("logs"), at.log ? 1 : 0);
    gl.uniform4f(tp.at("frame"), at.x, at.y, at.step, at.percent);
    gl.uniform1i(tp.at("litOn"), 1);
    const pack = this.litPack;
    for (const { ids, tint } of groups) {
      const [col, baseAlpha] = tint;
      gl.uniform4f(tp.at("litTint"), col[0] / 255, col[1] / 255, col[2] / 255, baseAlpha * at.fade);
      for (let off = 0; off < ids.length; off += 1024) {
        const count = Math.min(1024, ids.length - off);
        const words = (count + 1) >> 1;
        for (let j = 0; j < words; j++) {
          const lo = ids[off + j * 2]!;
          const hi = off + j * 2 + 1 < off + count ? ids[off + j * 2 + 1]! : 0;
          pack[j] = lo | (hi << 16);
        }
        gl.uniform4uiv(tp.at("litIds"), pack);
        gl.drawArrays(gl.TRIANGLES, 0, count * many * 6);
      }
    }
  }

  private weave(t: Threads, at: Laid, [left, top, wide, tall]: Rect) {
    const { gl, dpr: k, most } = this;
    if (!this.programs || !(most > 0)) return;
    const manyPaths = Math.floor(t.moves.length / t.steps);
    if (manyPaths < 1 || manyPaths > most || t.steps > most) return;
    const h = this.onCard(t, manyPaths);
    const base = [t.turn, t.marked, at.log, t.was && at.turn < 1 ? at.turn : 1, at.width, k, at.tints].join();
    if (at.settling && h.w > 0 && h.base === base && h.step > 0 && h.percent > 0) {
      const sx = at.step / h.step;
      const sy = at.percent / h.percent;
      const qx = at.x + (h.into / k) * sx;
      const qw = (h.w / k) * sx;
      const end = Math.min(left + wide, at.x + t.steps * at.step);
      const coversX = (h.into === 0 || qx <= left) && (h.into + h.w >= h.all || qx + qw >= end);
      if (sx >= 0.25 && sx <= 4 && sy >= 0.25 && sy <= 4 && coversX) return;
    }
    const all = Math.max(1, Math.ceil(t.steps * at.step * k));
    const seen = (px: number) => clamp(px - Math.round(at.x * k), 0, all);
    const [a, b] = [seen(Math.round(left * k)), seen(Math.round(left * k) + Math.round(wide * k))];
    const w = Math.max(1, Math.min(all, b - a + Math.round(2 * ASIDE * k), most));
    const into = clamp(a - Math.floor((w - (b - a)) / 2), 0, all - w);
    const high = clamp(Math.ceil((tall + 2 * SPARE) * k), 1, most);
    const spare = clamp((high / k - tall) / 2, SEEN, SPARE);
    const from = at.y - top + spare;
    const of = `${base},${at.step.toFixed(3)}`;
    const along = (h.into <= a && b <= h.into + h.w) || (h.into === into && h.w === w);
    const down = h.h === high && Math.abs(from - h.from) < spare;
    const off = h.percent > 0 ? Math.abs(Math.log(at.percent / h.percent)) * tall : Infinity;
    if (h.of === of && along && down && off < SEEN) return;
    Object.assign(h, { of, base, into, all, from, step: at.step, percent: at.percent });
    gl.bindFramebuffer(gl.FRAMEBUFFER, h.frame);
    if (h.w !== w || h.h !== high) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, h.picture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, high, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, h.picture, 0);
      [h.w, h.h] = [w, high];
    }
    gl.viewport(0, 0, w, high);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const p = this.programs.threads;
    this.use(p, w / k, high / k);
    [h.moves, h.was, h.marks].forEach((x, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, x);
    });
    gl.uniform1i(p.at("moves"), 0);
    gl.uniform1i(p.at("was"), 1);
    gl.uniform1i(p.at("marks"), 2);
    const first = clamp(Math.floor(into / (at.step * k)), 0, Math.max(0, t.steps - 1));
    const endStep = clamp(Math.ceil((into + w) / (at.step * k)), first + 1, t.steps);
    const [begin, many] = pieces(first, endStep - first);
    gl.uniform2i(p.at("part"), begin, many);
    gl.uniform1f(p.at("turn"), t.was ? at.turn : 1);
    gl.uniform1f(p.at("wide"), at.width);
    gl.uniform1f(p.at("logs"), at.log ? 1 : 0);
    gl.uniform4f(p.at("frame"), -into / k, from, at.step, at.percent);
    gl.uniform1i(p.at("litOn"), 0);
    packTints(at.tints, this.tintPack);
    gl.uniform4fv(p.at("tints"), this.tintPack);
    gl.drawArrays(gl.TRIANGLES, 0, manyPaths * many * 6);
    this.fboBakes++;
  }

  private onCard(t: Threads, many: number): OnCard {
    const { gl } = this;
    let h = this.held.get(t);
    if (!h) {
      for (const [old, { seen }] of this.held) {
        if (this.held.size < MOST || seen === this.frame) break;
        this.drop(old);
      }
      const blank = (filter: number = gl.NEAREST) => {
        const x = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, x);
        for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
        for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
        return x;
      };
      h = {
        moves: blank(),
        was: blank(),
        marks: blank(),
        turn: -1,
        marked: -1,
        seen: this.frame,
        frame: gl.createFramebuffer()!,
        picture: blank(gl.LINEAR),
        of: "",
        base: "",
        w: 0,
        h: 0,
        into: 0,
        all: 0,
        from: 0,
        step: 1,
        percent: 1,
      };
      this.held.set(t, h);
    }
    gl.activeTexture(gl.TEXTURE0);
    if (h.turn !== t.turn) {
      h.turn = t.turn;
      for (const [to, v] of [
        [h.moves, t.moves],
        [h.was, t.was && t.was.length === t.moves.length ? t.was : t.moves],
      ] as const) {
        gl.bindTexture(gl.TEXTURE_2D, to);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, t.steps, many, 0, gl.RED, gl.FLOAT, v);
      }
    }
    if (h.marked !== t.marked) {
      h.marked = t.marked;
      gl.bindTexture(gl.TEXTURE_2D, h.marks);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, many, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, t.marks);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    }
    return h;
  }
}

const FEWER = 8;

class Plain implements Paint {
  readonly backend = "2d" as const;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private held = false;
  private draws = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private c: CanvasRenderingContext2D,
  ) {}

  stats(): PainterStats {
    return { backend: "2d", fboBakes: 0, fboBlits: this.draws, heldFbos: 0 };
  }

  size(w: number, h: number, dpr: number, still = false) {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.dpr = Math.max(0.5, dpr);
    roomy(this.canvas, this.w, this.h, this.dpr, still);
    this.c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  close() {}

  begin() {
    this.c.clearRect(0, 0, this.w, this.h);
  }

  end() {
    this.clip(null);
  }

  clip(rect: Rect | null) {
    const c = this.c;
    if (this.held) c.restore();
    this.held = !!rect;
    if (rect) {
      c.save();
      c.beginPath();
      c.rect(...rect);
      c.clip();
    }
  }

  private ink(c: Rgb, a: number) {
    return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a)})`;
  }

  box(x0: number, y0: number, x1: number, y1: number, c: Rgb, a = 1) {
    if (a <= 0.004 || !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
    const { x, y, w, h } = whole(x0, y0, x1, y1, this.dpr);
    this.c.fillStyle = this.ink(c, a);
    this.c.fillRect(x, y, w, h);
  }

  dot(x: number, y: number, r: number, c: Rgb, a = 1) {
    if (a <= 0.004 || !(r > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.c.fillStyle = this.ink(c, a);
    this.c.beginPath();
    this.c.arc(x, y, r, 0, Math.PI * 2);
    this.c.fill();
  }

  ring(x: number, y: number, r: number, line: number, c: Rgb, a = 1) {
    if (a <= 0.004 || r <= line || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.c.strokeStyle = this.ink(c, a);
    this.c.lineWidth = line;
    this.c.beginPath();
    this.c.arc(x, y, r - line / 2, 0, Math.PI * 2);
    this.c.stroke();
  }

  stroke(x0: number, y0: number, x1: number, y1: number, width: number, c: Rgb, a = 1) {
    if (a <= 0.004 || !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return;
    this.c.strokeStyle = this.ink(c, a);
    this.c.lineWidth = width;
    this.c.lineCap = "round";
    this.c.beginPath();
    this.c.moveTo(x0, y0);
    this.c.lineTo(x1, y1);
    this.c.stroke();
  }

  band(x: ArrayLike<number>, top: ArrayLike<number>, low: ArrayLike<number>, c: Rgb, a: number) {
    const n = Math.min(x.length, top.length, low.length);
    if (n < 2 || a <= 0.004) return;
    const xs: number[] = [];
    const ts: number[] = [];
    const ls: number[] = [];
    for (let i = 0; i < n; i++) {
      if (Number.isFinite(x[i]) && Number.isFinite(top[i]) && Number.isFinite(low[i])) {
        xs.push(x[i]!);
        ts.push(top[i]!);
        ls.push(low[i]!);
      }
    }
    if (xs.length < 2) return;
    this.c.fillStyle = this.ink(c, a);
    this.c.beginPath();
    this.c.moveTo(xs[0]!, ts[0]!);
    for (let i = 1; i < xs.length; i++) this.c.lineTo(xs[i]!, ts[i]!);
    for (let i = xs.length - 1; i >= 0; i--) this.c.lineTo(xs[i]!, ls[i]!);
    this.c.closePath();
    this.c.fill();
  }

  threads(t: Threads, at: Laid) {
    if (!validThreads(t, at)) return;
    this.draws++;
    const many = Math.floor(t.moves.length / t.steps);
    const y = (m: number) => at.y - (at.log ? Math.log(Math.max(1e-6, 1 + m / 100)) * 100 : m) * at.percent;
    const thread = (who: number) => {
      if (who < 0 || who >= many) return;
      const moves = t.moves.subarray(who * t.steps, (who + 1) * t.steps);
      const first = y(moves[0]!);
      this.c.beginPath();
      this.c.moveTo(at.x, at.y);
      this.c.quadraticCurveTo(at.x, (at.y + first) / 2, at.x + at.step, first);
      for (let k = 1; k < t.steps; k++) this.c.lineTo(at.x + (k + 1) * at.step, y(moves[k]!));
      this.c.stroke();
    };
    this.c.lineWidth = at.width;
    this.c.globalAlpha = clamp(at.fade * (at.dim ?? 1));
    for (let who = 0; who < many; who += FEWER) {
      const idx = t.marks[who] ?? 0;
      const entry = at.tints[idx];
      if (!entry) continue;
      const [tint, a] = entry;
      if (a <= 0) continue;
      this.c.strokeStyle = this.ink(tint, Math.min(1, a * FEWER * 0.5));
      thread(who);
    }
    if (at.lit?.length) {
      this.c.globalAlpha = 1;
      for (const { ids, tint } of at.lit) {
        if (!ids.length) continue;
        const stride = Math.max(1, Math.floor(ids.length / 128));
        const alpha = Math.min(1, tint[1] * at.fade * (stride === 1 ? 1 : stride * 0.5));
        if (alpha <= 0.004) continue;
        this.c.strokeStyle = this.ink(tint[0], alpha);
        for (let j = 0; j < ids.length; j += stride) thread(ids[j]!);
      }
    }
    this.c.globalAlpha = 1;
  }
}

function validThreads(t: Threads, at: Laid): boolean {
  if (!(t.steps >= 1) || !Number.isInteger(t.steps)) return false;
  if (t.moves.length === 0 || t.moves.length % t.steps !== 0) return false;
  const many = t.moves.length / t.steps;
  if (t.marks.length < many) return false;
  if (!(at.step > 0) || !(at.percent > 0) || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return false;
  return true;
}

function whole(x0: number, y0: number, x1: number, y1: number, k: number) {
  const [lx, rx] = x0 <= x1 ? [x0, x1] : [x1, x0];
  const [ty, by] = y0 <= y1 ? [y0, y1] : [y1, y0];
  const x = Math.round(lx * k) / k;
  const y = Math.round(ty * k) / k;
  return { x, y, w: Math.max(1, Math.round((rx - lx) * k)) / k, h: Math.max(1, Math.round((by - ty) * k)) / k };
}
