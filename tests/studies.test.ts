import assert from "node:assert/strict";
import { test } from "node:test";
import { atr, bollinger, dayStart, donchian, ema, macd, profile, rsi, sma, stochastic, supertrend, vwap } from "../src/indicators/studies.ts";
import type { Bar } from "../src/types.ts";

const figures = (v: ArrayLike<number>) => Array.from(v, (x) => (Number.isNaN(x) ? null : +x.toFixed(6)));
const bar = (t: number, h: number, l: number, c: number, v = 1, o = c): Bar => ({ t, o, h, l, c, v });
const sum = (v: ArrayLike<number>) => Array.from(v).reduce((a, b) => a + b, 0);
const at = (s: string) => Date.parse(s);
const price = (i: number) => 100 + 8 * Math.sin(i / 9) + 3 * Math.sin(i / 2.3);
const walk = Array.from({ length: 400 }, (_, i): Bar => {
  const [o, c] = [price(i - 1), price(i)];
  return {
    t: i * 60_000,
    o,
    h: Math.max(o, c) + Math.sin(i) ** 2,
    l: Math.min(o, c) - Math.cos(i * 3) ** 2,
    c,
    v: 50 + 40 * Math.sin(i * 7),
  };
});
const closes = walk.map((b) => b.c);

test("SMA and EMA seed accurately from the first n finite values", () => {
  assert.deepEqual(figures(sma([1, 2, 3, 4, 8], 3)), [null, null, 2, 3, 5]);
  assert.deepEqual(figures(ema([1, 2, 3, 4, 8], 3)), [null, null, 2, 3, 5.5]);
});

test("RSI matches reference StockCharts values and extreme trends", () => {
  assert.deepEqual(figures(rsi([10, 11, 10.5, 11.5, 11], 2)), [null, null, 66.666667, 85.714286, 54.545455]);
  assert.deepEqual(figures(rsi([1, 2, 3, 5, 8, 13], 3)), [null, null, null, 100, 100, 100]);
  assert.deepEqual(figures(rsi([13, 8, 5, 3, 2, 1], 3)), [null, null, null, 0, 0, 0]);
  const c = [
    44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.614, 46.282, 46.282,
    46.0028, 46.0328, 46.4116, 46.2222, 45.6439,
  ];
  assert.deepEqual(
    Array.from(rsi(c, 14).slice(14), (x) => x.toFixed(2)),
    ["70.53", "66.32", "66.55", "69.41", "66.36", "57.97"],
  );
});

test("MACD, ATR, Bollinger, Donchian, Stochastic, and Supertrend match exact reference calculations", () => {
  const { line, signal, bars } = macd([1, 2, 3, 4, 8], 2, 3, 2);
  assert.deepEqual(figures(line), [null, null, 0.5, 0.5, 1]);
  assert.deepEqual(figures(signal), [null, null, null, 0.5, 0.833333]);
  assert.deepEqual(figures(bars), [null, null, null, 0, 0.166667]);

  assert.deepEqual(figures(atr([bar(0, 10, 8, 9), bar(1, 11, 9, 10), bar(2, 15, 12, 14), bar(3, 13, 11, 12)], 2)), [null, null, 3.5, 3.25]);

  const bb = bollinger([2, 4, 4, 4, 5, 5, 7, 9, 10], 8, 2);
  assert.deepEqual(
    [bb.mid, bb.up, bb.down].map((v) => figures(v).slice(6)),
    [
      [null, 5, 6],
      [null, 9, 10.472136],
      [null, 1, 1.527864],
    ],
  );

  // Numerically stable Welford variance at large price levels
  const highPx = bollinger(
    Array.from({ length: 200 }, (_, i) => 1e8 + (i % 2) * 0.01),
    20,
    1,
  );
  assert.ok(Math.abs(highPx.up[199]! - highPx.down[199]! - 0.01) < 1e-6);

  const six = [bar(0, 5, 3, 4), bar(1, 7, 5, 6), bar(2, 6, 2, 4), bar(3, 4, 1, 4), bar(4, 3, 2, 2), bar(5, 8, 4, 8)];
  const dc = donchian(six, 3);
  assert.deepEqual(figures(dc.up), [null, null, 7, 7, 6, 8]);
  assert.deepEqual(figures(dc.down), [null, null, 2, 1, 1, 1]);
  const st = stochastic(six, 3, 2);
  assert.deepEqual(figures(st.k), [null, null, 40, 50, 20, 100]);
  assert.deepEqual(figures(st.d), [null, null, null, 45, 35, 60]);

  const highs = [11, 12, 14, 13, 12, 10, 14, 15, 13, 13, 15];
  const lows = [9, 10, 12, 11, 8, 8, 10, 13, 11, 9, 11];
  const ends = [10, 12, 13, 12, 9, 9, 13, 14, 12, 10, 15];
  const sup = supertrend(
    ends.map((c, i) => bar(i, highs[i]!, lows[i]!, c)),
    1,
    1,
  );
  assert.deepEqual(figures(sup.line), [null, 9, 11, 11, 13, 11, 7, 12, 12, 15, 15]);
  assert.deepEqual([...sup.up], [0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0]);
});

test("VWAP resets cleanly on session boundaries and Volume Profile preserves total volume and 70% VA", () => {
  const starts = (t: number) => (t < 10 ? 0 : 10);
  const bars = [bar(0, 12, 6, 12, 1), bar(1, 20, 20, 20, 3), bar(9, 99, 99, 99, 0), bar(10, 50, 50, 50, 0), bar(11, 30, 30, 30, 2)];
  const v = vwap(bars, starts);
  assert.deepEqual(figures(v.mid), [10, 17.5, 17.5, null, 30]);
  assert.deepEqual(figures(v.up1), [10, 21.830127, 21.830127, null, 30]);
  assert.deepEqual(figures(v.down1), [10, 13.169873, 13.169873, null, 30]);

  const [from, to] = [walk[100]!.t, walk[300]!.t];
  const prof = profile(walk, from, to, 48)!;
  const all = prof.up.map((vol, i) => vol + prof.down[i]!);
  const want = sum(walk.slice(100, 300).map((b) => b.v));
  assert.ok(Math.abs(sum(all) - want) < 1e-9 * want);
  assert.ok(prof.low <= prof.poc && prof.poc <= prof.high);
  assert.equal(dayStart(at("2026-12-24T23:59:59Z")), at("2026-12-24T00:00:00Z"));
});

test("interior NaN resets cleanly instead of poisoning subsequent outputs, and n <= 0 is clamped", () => {
  const series = [10, 11, 12, NaN, 20, 22, 24, 26];
  assert.deepEqual(figures(sma(series, 2)), [null, 10.5, 11.5, null, null, 21, 23, 25]);
  assert.deepEqual(figures(ema(series, 2)).slice(-2), [23, 25]);
  assert.ok(Number.isFinite(bollinger(series, 2, 2).mid[7]!));
  assert.ok(Number.isFinite(rsi(series, 2)[7]!));
  assert.deepEqual(figures(sma([4, 6], 0)), [4, 6]);
  assert.equal(sma(closes, 20).length, closes.length);
});
