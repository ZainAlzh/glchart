import assert from "node:assert/strict";
import { test } from "node:test";
import {
  browserStore,
  Drawings,
  FIB,
  hit,
  levelsOf,
  lineOf,
  Maker,
  memoryStore,
  move,
  parts,
  points,
  snap,
  strokes,
  type Drawing,
  type Kind,
  type Point,
  type Stroke,
  type View,
} from "../src/drawings/index.ts";
import type { Bar } from "../src/types.ts";

const MIN = 60_000;
const view: View = { x: (t) => t / MIN, t: (x) => x * MIN, y: (px) => 1000 - px, px: (y) => 1000 - y };
const log: View = { ...view, y: (px) => 1000 - 200 * Math.log(px), px: (y) => Math.exp((1000 - y) / 200) };
const at = (minute: number, px: number): Point => ({ t: minute * MIN, px });
const read = (s: string) => s.split(", ").map((p) => at(...(p.split(" ").map(Number) as [number, number])));
const seen = (d: Drawing | null) => d?.at.map(({ t, px }) => `${+(t / MIN).toFixed(6)} ${+px.toFixed(6)}`).join(", ");
const made = (kind: Kind, s: string): Drawing => ({ id: "d", kind, at: read(s) });

const EACH: Record<Kind, Drawing> = {
  trend: made("trend", "10 100, 50 140"),
  ray: made("ray", "10 100, 50 120"),
  level: made("level", "10 100"),
  moment: made("moment", "10 100"),
  zone: made("zone", "10 100, 50 200"),
  channel: made("channel", "10 100, 50 140, 30 180"),
  fib: made("fib", "10 100, 50 200"),
  measure: made("measure", "10 100, 50 140"),
  long: made("long", "10 100, 50 80, 50 140"),
  short: made("short", "10 100, 50 120, 50 60"),
  note: made("note", "10 100"),
  gate: made("gate", "10 100, 10 140"),
};
const all = Object.values(EACH);

function along(s: Stroke, k: number) {
  const inside = (v: number) => Math.max(-500, Math.min(1500, v));
  const [x0, y0, x1, y1] = [s.x0, s.y0, s.x1, s.y1].map(inside) as [number, number, number, number];
  const steep = s.x0 === s.x1;
  const x = x0 + (x1 - x0) * k;
  const y = steep ? y0 + (y1 - y0) * k : s.y0 + ((s.y1 - s.y0) * (x - s.x0)) / (s.x1 - s.x0);
  const long = Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
  return { x, y, off: { x: (s.y1 - s.y0) / long, y: (s.x0 - s.x1) / long } };
}

test("Maker builds every tool in its exact press count and preserves live drafts", () => {
  assert.equal(all.map((d) => points(d.kind)).join(" "), "2 2 1 1 2 3 2 2 3 3 1 2");
  for (const d of all) {
    const m = new Maker();
    m.begin(d.kind);
    d.at.forEach((p, i) => {
      m.hover(p);
      assert.equal(m.draft!.at.length, points(d.kind), d.kind);
      const whole = m.press(p);
      assert.equal(!!whole, i === points(d.kind) - 1, `${d.kind} at press ${i + 1}`);
      if (whole) assert.deepEqual([seen(whole), whole.kind, m.draft], [seen(d), d.kind, null]);
    });
  }
});

test("hit-testing, handles, and linear/log geometry match visual strokes", () => {
  for (const v of [view, log]) {
    for (const d of all) {
      parts(d, v).forEach(({ x, y }, i) => {
        const h = hit(d, v, x + 2, y, 6)!;
        assert.ok(h.gap <= 2 && h.part === i, `${d.kind} part ${i}`);
      });
      for (const s of strokes(d, v)) {
        const { x, y, off } = along(s, 0.2);
        const on = hit(d, v, x, y, 6)!;
        assert.ok(on.gap < 1e-6 && on.part === (s.part ?? "body"));
        const beside = hit(d, v, x + off.x * 3, y + off.y * 3, 6)!;
        assert.ok(Math.abs(beside.gap - 3) < 1e-6);
      }
    }
    const [from, to] = [at(20, 110), at(27, 135)];
    const dy = v.y(to.px) - v.y(from.px);
    for (const d of all) {
      const moved = move(d, "body", to, from, v === log);
      d.at.forEach((p, i) => {
        const went = v.y(moved.at[i]!.px) - v.y(p.px);
        assert.ok(Math.abs(went - (d.kind === "moment" ? 0 : dy)) < 1e-6);
      });
    }
  }
  const fib = levelsOf(EACH.fib);
  assert.equal(+fib[FIB.indexOf(0.618)]!.toFixed(3), 138.2);
  assert.equal(lineOf(EACH.trend)!(30 * MIN), 120);
});

test("OHLC magnet snap targets nearest bar price within reach", () => {
  const bar = (m: number, o: number, h: number, l: number, c: number): Bar => ({ t: m * MIN, o, h, l, c, v: 1 });
  const bars = [bar(0, 100, 120, 90, 110), bar(5, 110, 150, 105, 140), bar(10, 140, 145, 100, 104)];
  const p = snap(at(6, 148), bars, { ...view, now: 20 * MIN }, 4);
  assert.deepEqual([p.t / MIN, p.px], [7.5, 150]);
  const far = snap(at(6, 128), bars, { ...view, now: 20 * MIN }, 4);
  assert.deepEqual([far.t / MIN, far.px], [6, 128]);
});

test("Drawings undo/redo, cross-tab sync, configurable prefix, and corrupt-storage resilience", () => {
  const s = memoryStore();
  const [here, there] = [new Drawings(s), new Drawings(s)];
  const named = (id: string, px = 100): Drawing => ({ id, kind: "level", at: [at(0, px)] });
  here.put("BTC", named("a"));
  there.heard("glchart.drawings.BTC");
  assert.equal(there.all("BTC").length, 1);
  here.put("BTC", named("b"));
  assert.equal(here.undo(), "BTC");
  assert.equal(here.all("BTC").length, 1);
  assert.equal(here.redo(), "BTC");
  assert.equal(here.all("BTC").length, 2);

  const corrupt = memoryStore({ "glchart.drawings.BAD": '[{"id":"x",' });
  assert.deepEqual(new Drawings(corrupt).all("BAD"), []);

  // Safe fallback when localStorage getter throws (e.g. private browsing)
  Object.defineProperty(globalThis, "localStorage", {
    get: () => {
      throw new Error("denied");
    },
    configurable: true,
  });
  const d = new Drawings(browserStore);
  d.put("BTC", named("mem"));
  assert.equal(d.all("BTC")[0]!.id, "mem");
});
