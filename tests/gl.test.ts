import assert from "node:assert/strict";
import { test } from "node:test";
import { OPENS, painter, roomy, type Laid, type Threads } from "../src/gl.ts";

class Sheet extends EventTarget {
  emptied = 0;
  isConnected = false;
  style: Record<string, string> = {};
  private size: [number, number] = [300, 150];
  constructor(readonly gl: unknown) {
    super();
  }
  getContext = (kind?: string) => (kind === "2d" ? null : this.gl);
  get width() {
    return this.size[0];
  }
  set width(v) {
    this.emptied++;
    this.size[0] = v;
  }
  get height() {
    return this.size[1];
  }
  set height(v) {
    this.emptied++;
    this.size[1] = v;
  }
}

function card({ most = 16_384, lost = false, broken = false, lasts = Infinity } = {}) {
  const it = {
    lost,
    drew: { threads: 0, laid: 0, bands: 0, boxes: 0 },
    pieces: 0,
    views: [] as number[][],
    holds: new Map<object, string>(),
    sizes: new Map<object, [w: number, h: number]>(),
    sent: [] as unknown[],
    picture: [0, 0] as [w: number, h: number],
    told: {} as Record<string, number[]>,
    unheard: [] as string[],
  };
  let bound: object = {};
  const own: Record<string, unknown> = {
    isContextLost: () => it.lost,
    getParameter: () => (it.lost ? null : most),
    getExtension: () => (it.lost ? null : { loseContext: () => (it.lost = true) }),
    getShaderParameter: () => !it.lost && !broken,
    getShaderInfoLog: () => (it.lost ? null : "shader compile error"),
    getProgramParameter: () => !it.lost,
    getUniformLocation: (_: object, name: string) => (it.lost ? null : name),
    bindTexture: (_: string, t: object) => (bound = t),
    texImage2D: (_: string, __: number, ___: string, w: number, h: number, ...[, , , data]: unknown[]) => {
      it.sizes.set(bound, [w, h]);
      if (data) it.sent.push(data);
      else it.picture = [w, h];
    },
    drawArrays: (as: string, _: number, n: number) => {
      if (as === "TRIANGLES") {
        it.drew.threads++;
        it.pieces = n / 6;
      } else if (n === 4) {
        it.drew.laid++;
      } else {
        it.drew.bands++;
      }
    },
    drawArraysInstanced: (_: string, __: number, ___: number, count: number) => {
      it.drew.boxes += count;
    },
    viewport: (...at: number[]) => it.views.push(at),
    uniform4f: (name: string, ...v: number[]) => (it.told[name] = v),
    uniform2i: (name: string, ...v: number[]) => (it.told[name] = v),
    uniform4fv: (name: string, v: Float32Array) => (it.told[name] = Array.from(v)),
  };
  const wants = "shaderSource compileShader attachShader linkProgram getProgramParameter getShaderParameter getUniformLocation".split(" ");
  const asked = (name: string) => {
    if (/^[A-Z\d_]+$/.test(name)) return name;
    return (...by: unknown[]) => {
      if (it.lost && name !== "isContextLost") it.unheard.push(name);
      if (by[0] === null && wants.includes(name)) throw new TypeError(`${name} received null`);
      const [, does, what] = /^(create|delete)(\w+)$/.exec(name) ?? [];
      if (does === "delete") return void it.holds.delete(by[0] as object);
      if (does !== "create") return (own[name] as ((...by: unknown[]) => unknown) | undefined)?.(...by);
      if (--lasts < 0) it.lost = true;
      if (it.lost) return null;
      const made = {};
      it.holds.set(made, what!);
      return made;
    };
  };
  const on = new Sheet(new Proxy({}, { get: (_, k) => asked(String(k)) }));
  const many = (what: string) => [...it.holds.values()].filter((x) => x === what).length;
  const says = (what: "lost" | "restored") => {
    it.lost = what === "lost";
    const e = new Event(`webglcontext${what}`, { cancelable: true });
    on.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return Object.assign(it, { on, many, says, sheet: on as unknown as HTMLCanvasElement });
}

const futures = (n = 1024, steps = 24): Threads => ({
  moves: new Float32Array(n * steps),
  was: null,
  steps,
  marks: new Uint8Array(n),
  turn: 0,
  marked: 1,
});

const ALONG = OPENS + 23;
const CLIP = [0, 32, 800, 500] as const;
const AT: Laid = { x: 400, y: 280, step: 12, percent: 120, log: false, turn: 1, width: 0.7, tints: [], fade: 1 };

function draw(p: ReturnType<typeof painter>, ...all: Threads[]) {
  p.begin();
  p.clip([...CLIP]);
  for (const t of all) p.threads(t, AT);
  p.end();
}

test("roomy() grows in 256px quanta without emptying during shrinks, and floors zero dimensions", () => {
  const { views, on, sheet } = card();
  const p = painter(sheet);
  p.size(1000, 700, 2);
  const { emptied } = on;
  for (const by of [-4, 4]) {
    for (let i = 0, h = by < 0 ? 700 : 668; i <= 8; i++, h += by) {
      p.size(1000, h, 2);
      p.begin();
      p.end();
      assert.deepEqual(views.at(-1), [0, on.height - 2 * h, 2000, 2 * h]);
    }
  }
  assert.equal(on.emptied, emptied);
  const zero = new Sheet(null);
  zero.width = 512;
  zero.height = 512;
  roomy(zero as unknown as HTMLCanvasElement, 0, 0, 1, true);
  assert.deepEqual([zero.width, zero.height], [256, 256], `floored zero canvas: ${zero.width}x${zero.height}`);
});

test("FBO caches 1,024-path renders across minor ticks and fade, re-baking only on scale drift or mark changes", () => {
  const t = futures();
  const c = card();
  const p = painter(c.sheet);
  p.size(900, 600, 2);
  const frame = (o: Partial<Laid> = {}) => {
    p.begin();
    p.clip([...CLIP]);
    p.threads(t, { ...AT, ...o });
    p.end();
  };
  for (let i = 0; i < 120; i++) frame({ y: 280 + 6 * Math.sin(i), percent: 120 * (1 + 2e-4 * Math.sin(i / 3)) });
  assert.deepEqual([c.drew.threads, c.drew.laid], [1, 120]);
  for (let i = 0; i < 15; i++) frame({ fade: i / 15 });
  assert.deepEqual([c.drew.threads, c.drew.laid], [1, 135]);
  const before = c.drew.threads;
  frame({ percent: 60 });
  frame({ percent: 60, y: 230 });
  t.marked++;
  frame({ percent: 60, y: 230 });
  assert.equal(c.drew.threads, before + 3);
  assert.equal(p.stats().fboBakes, c.drew.threads);
});

test("threads() renders cleanly even when clip() is not set, and pads tints uniform to 5 vec4 slots", () => {
  const c = card();
  const p = painter(c.sheet);
  p.size(800, 500, 1);
  p.begin();
  p.threads(futures(16, 1), { ...AT, tints: [[[10, 20, 30], 0.5]] });
  p.end();
  assert.equal(c.drew.threads, 1);
  assert.equal(c.drew.laid, 1);
  assert.equal(c.told.tints?.length, 20);
});

test("LRU cache caps GPU thread sets at 12 and never evicts active frame sets", () => {
  const c = card();
  const p = painter(c.sheet);
  const all = Array.from({ length: 16 }, () => futures(8));
  p.size(900, 600, 1);
  for (const t of all.slice(0, 12)) draw(p, t);
  assert.deepEqual([c.many("Texture"), c.many("Framebuffer")], [48, 12]);
  draw(p, all[0]!);
  draw(p, all[12]!);
  assert.deepEqual([c.many("Texture"), c.many("Framebuffer")], [48, 12]);
  draw(p, ...all.slice(0, 14));
  assert.equal(c.many("Framebuffer"), 14);
  draw(p, all[15]!);
  assert.equal(c.many("Framebuffer"), 12);
});

test("hover-lit path subsets overlay directly without texture uploads or FBO re-bakes", () => {
  const t = futures(1024);
  const c = card();
  const p = painter(c.sheet);
  p.size(900, 600, 2);
  const frame = (o: Partial<Laid> = {}) => {
    p.begin();
    p.clip([...CLIP]);
    p.threads(t, { ...AT, ...o });
    p.end();
  };
  frame();
  assert.deepEqual([c.drew.threads, c.pieces], [1, ALONG * 1024]);
  const sent = c.sent.length;
  const ids = Uint16Array.from({ length: 64 }, (_, i) => i * 16);
  frame({ lit: [{ ids, tint: [[62, 166, 255], 0.5] }], dim: 0.5 });
  assert.equal(c.sent.length, sent);
  assert.equal(c.pieces, 64 * ALONG);
});

test("spring settling stretches cached FBO smoothly without re-baking until settled", () => {
  const t = futures(1024);
  const c = card();
  const p = painter(c.sheet);
  p.size(900, 600, 2);
  const frame = (o: Partial<Laid> = {}) => {
    p.begin();
    p.clip([...CLIP]);
    p.threads(t, { ...AT, ...o });
    p.end();
  };
  frame({ step: 12, percent: 120, settling: false });
  assert.equal(c.drew.threads, 1);
  for (let i = 1; i <= 15; i++) frame({ step: 12 + i * 0.5, percent: 120 + i * 2, settling: true });
  assert.equal(c.drew.threads, 1);
  frame({ step: 20, percent: 150, settling: false });
  assert.equal(c.drew.threads, 2);
});

test("webglcontextlost and webglcontextrestored recover all GPU resources cleanly", () => {
  const c = card();
  let restored = 0;
  const p = painter(c.sheet, { onRestored: () => restored++ });
  const t = futures(8);
  p.size(900, 600, 1);
  draw(p, t);
  assert.equal(c.says("lost"), true);
  c.unheard.length = 0;
  draw(p, t);
  assert.deepEqual([c.unheard, restored], [[], 0]);
  c.holds.clear();
  c.says("restored");
  assert.deepEqual([c.many("Program"), restored], [4, 1]);
  p.close();
  assert.equal(c.holds.size, 0);
  assert.equal(c.lost, true);
});

test("Painter.close() preserves context on connected canvas and frees VRAM", () => {
  const c = card();
  c.on.isConnected = true;
  const p = painter(c.sheet);
  p.size(900, 600, 1);
  draw(p, futures(8));
  p.close();
  assert.deepEqual([c.holds.size, c.lost], [0, false]);
  c.on.isConnected = false;
  const again = painter(c.sheet);
  again.close();
  assert.equal(c.lost, true);
});

test("NaN coordinates, inverted boxes, invalid bands, and extreme log moves are handled safely", () => {
  const c = card();
  const p = painter(c.sheet);
  p.size(400, 300, 1);
  p.begin();
  p.box(NaN, 10, 20, 30, [255, 0, 0], 1);
  p.dot(10, NaN, 4, [255, 0, 0], 1);
  p.box(50, 60, 20, 10, [0, 255, 0], 1); // inverted corners normalized
  p.band([0, 10, 20], [10, NaN, 30], [20, 25, 40], [0, 0, 255], 0.5);
  p.band([0, 10], [10, 20], [20, 30], [0, 0, 255], 0); // alpha guard
  p.end();
  assert.equal(c.drew.boxes, 1);
  assert.equal(c.drew.bands, 0);

  // Canvas2D fallback handles out-of-range marks and <= -100% log moves without throwing
  const strokes: string[] = [];
  let curStroke = "";
  const ctx = new Proxy(
    {},
    {
      get: (_, k) => (k === "stroke" ? () => strokes.push(curStroke) : () => {}),
      set: (_, k, v) => {
        if (k === "strokeStyle") curStroke = String(v);
        return true;
      },
    },
  );
  const canvas = { width: 0, height: 0, style: {}, getContext: (kind: string) => (kind === "2d" ? ctx : null) };
  const p2 = painter(canvas as unknown as HTMLCanvasElement, { mode: "2d" });
  assert.equal(p2.backend, "2d");
  p2.size(400, 300, 1);
  const t = futures(16, 4);
  t.moves.fill(-120); // extreme move below -100%
  t.marks.fill(99); // out of tints bounds
  p2.begin();
  p2.threads(t, {
    ...AT,
    log: true,
    tints: [[[100, 100, 100], 0.2]],
    lit: [{ ids: Uint16Array.from([0, 1]), tint: [[62, 166, 255], 0.5] }],
  });
  p2.end();
  assert.ok(strokes.includes("rgba(62,166,255,0.5)"));
});
