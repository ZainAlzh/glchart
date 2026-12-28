import { DAY } from "../format.ts";
import type { Bar } from "../types.ts";

/**
 * Pure zero-dependency technical analysis indicators.
 * Each returns a `Float64Array` aligned to input bars (`NaN` before warmup or on missing data).
 */
const blank = (length: number) => new Float64Array(length).fill(NaN);

function firstFinite(v: ArrayLike<number>): number {
  let i = 0;
  while (i < v.length && !Number.isFinite(v[i])) i++;
  return i;
}

/** Simple moving average over the last `n` finite observations. */
export function sma(v: ArrayLike<number>, n: number): Float64Array {
  const out = blank(v.length);
  const period = Math.max(1, Math.floor(n));
  let sum = 0;
  let valid = 0;
  const win = new Float64Array(period);
  let head = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i]!;
    if (!Number.isFinite(x)) {
      sum = 0;
      valid = 0;
      head = 0;
      continue;
    }
    if (valid < period) {
      win[head] = x;
      sum += x;
      valid++;
      head = (head + 1) % period;
    } else {
      sum += x - win[head]!;
      win[head] = x;
      head = (head + 1) % period;
    }
    if (valid === period) out[i] = sum / period;
  }
  return out;
}

/** Exponential moving average seeded with the SMA of the first `n` finite samples. */
export function ema(v: ArrayLike<number>, n: number): Float64Array {
  const out = blank(v.length);
  const period = Math.max(1, Math.floor(n));
  const k = 2 / (period + 1);
  let seedSum = 0;
  let valid = 0;
  let at = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i]!;
    if (!Number.isFinite(x)) {
      seedSum = 0;
      valid = 0;
      at = 0;
      continue;
    }
    valid++;
    if (valid < period) {
      seedSum += x;
    } else if (valid === period) {
      at = (seedSum + x) / period;
      out[i] = at;
    } else {
      at += k * (x - at);
      out[i] = at;
    }
  }
  return out;
}

const wilder = (was: number, x: number, count: number, n: number) => was + (x - (count > n ? was : 0)) / n;

/** Wilder's Relative Strength Index (0..100; flat prices evaluate to 50). */
export function rsi(closes: ArrayLike<number>, n: number): Float64Array {
  const out = blank(closes.length);
  const period = Math.max(1, Math.floor(n));
  let up = 0;
  let down = 0;
  let count = 0;
  let prev = NaN;
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i]!;
    if (!Number.isFinite(c)) {
      up = down = count = 0;
      prev = NaN;
      continue;
    }
    if (!Number.isFinite(prev)) {
      prev = c;
      continue;
    }
    count++;
    const delta = c - prev;
    prev = c;
    up = wilder(up, Math.max(0, delta), count, period);
    down = wilder(down, Math.max(0, -delta), count, period);
    if (count >= period) out[i] = up + down === 0 ? 50 : 100 * (up / (up + down));
  }
  return out;
}

/** Moving Average Convergence Divergence (fast EMA - slow EMA, signal EMA, histogram). */
export function macd(closes: ArrayLike<number>, fast: number, slow: number, signal: number) {
  const late = ema(closes, slow);
  const line = ema(closes, fast).map((x, i) => x - late[i]!);
  const behind = ema(line, signal);
  return { line, signal: behind, bars: line.map((x, i) => x - behind[i]!) };
}

/** Wilder's Average True Range (includes overnight/inter-bar gaps). */
export function atr(bars: Bar[], n: number): Float64Array {
  const out = blank(bars.length);
  const period = Math.max(1, Math.floor(n));
  let at = 0;
  let count = 0;
  let prevClose = NaN;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]!;
    if (!Number.isFinite(b?.h) || !Number.isFinite(b?.l) || !Number.isFinite(b?.c)) {
      at = count = 0;
      prevClose = NaN;
      continue;
    }
    if (!Number.isFinite(prevClose)) {
      prevClose = b.c;
      continue;
    }
    count++;
    at = wilder(at, Math.max(b.h, prevClose) - Math.min(b.l, prevClose), count, period);
    prevClose = b.c;
    if (count >= period) out[i] = at;
  }
  return out;
}

/** Rolling Bollinger Bands using numerically stable Welford variance updates. */
export function bollinger(closes: ArrayLike<number>, n: number, k: number) {
  const mid = blank(closes.length);
  const up = blank(closes.length);
  const down = blank(closes.length);
  const period = Math.max(1, Math.floor(n));
  const win = new Float64Array(period);
  let head = 0;
  let valid = 0;
  let mean = 0;
  let square = 0;
  for (let i = 0; i < closes.length; i++) {
    const x = closes[i]!;
    if (!Number.isFinite(x)) {
      head = valid = 0;
      mean = square = 0;
      continue;
    }
    const was = mean;
    if (valid < period) {
      win[head] = x;
      valid++;
      head = (head + 1) % period;
      mean += (x - was) / valid;
      square += (x - was) * (x - mean);
    } else {
      const gone = win[head]!;
      win[head] = x;
      head = (head + 1) % period;
      mean += (x - gone) / period;
      square += (x - gone) * (x - mean + gone - was);
    }
    if (valid < period) continue;
    const far = k * Math.sqrt(Math.max(0, square) / period);
    mid[i] = mean;
    up[i] = mean + far;
    down[i] = mean - far;
  }
  return { mid, up, down };
}

function furthest(v: number[], n: number, side: 1 | -1): Float64Array {
  const out = blank(v.length);
  const period = Math.max(1, Math.floor(n));
  const still = new Int32Array(v.length);
  let a = 0;
  let b = 0;
  let streak = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i]!;
    if (!Number.isFinite(x)) {
      a = b = streak = 0;
      continue;
    }
    streak++;
    while (b > a && side * v[still[b - 1]!]! <= side * x) b--;
    still[b++] = i;
    if (still[a]! <= i - period) a++;
    if (streak >= period) out[i] = v[still[a]!]!;
  }
  return out;
}

/** Rolling highest high and lowest low over the last `n` bars. */
export function donchian(bars: Bar[], n: number) {
  const highs = bars.map((b) => (b ? b.h : NaN));
  const lows = bars.map((b) => (b ? b.l : NaN));
  return { up: furthest(highs, n, 1), down: furthest(lows, n, -1) };
}

/** Fast `%K` and SMA-smoothed `%D` stochastic oscillator. */
export function stochastic(bars: Bar[], n: number, smooth: number) {
  const { up, down } = donchian(bars, n);
  const k = up.map((hi, i) => {
    const lo = down[i]!;
    const c = bars[i]?.c ?? NaN;
    if (!Number.isFinite(hi) || !Number.isFinite(lo) || !Number.isFinite(c)) return NaN;
    return hi === lo ? 50 : 100 * ((c - lo) / (hi - lo));
  });
  return { k, d: sma(k, smooth) };
}

/** ATR-based Supertrend line with trend direction flag (`up[i] === 1` when bullish). */
export function supertrend(bars: Bar[], n: number, k: number) {
  const period = Math.max(1, Math.floor(n));
  const range = atr(bars, period);
  const line = blank(bars.length);
  const up = new Uint8Array(bars.length);
  const start = firstFinite(range);
  if (start >= bars.length) return { line, up };
  let rising = bars[start]!.c >= (bars[Math.max(0, start - period)]?.c ?? bars[start]!.c);
  let under = -Infinity;
  let over = Infinity;
  for (let i = start; i < bars.length; i++) {
    const r = range[i]!;
    const b = bars[i]!;
    const prev = bars[i - 1];
    if (!Number.isFinite(r) || !Number.isFinite(b?.h) || !Number.isFinite(b?.l) || !Number.isFinite(b?.c) || !Number.isFinite(prev?.c)) {
      under = -Infinity;
      over = Infinity;
      continue;
    }
    const mid = (b.h + b.l) / 2;
    const far = k * r;
    under = prev!.c < under ? mid - far : Math.max(under, mid - far);
    over = prev!.c > over ? mid + far : Math.min(over, mid + far);
    rising = rising ? b.c >= under : b.c > over;
    line[i] = rising ? under : over;
    up[i] = +rising;
  }
  return { line, up };
}

/** UTC day boundary (00:00:00 UTC) containing timestamp `t` in milliseconds. */
export const dayStart = (t: number) => Math.floor(t / DAY) * DAY;

/** Session-anchored Volume-Weighted Average Price with +/- 1 standard deviation bands. */
export function vwap(bars: Bar[], starts: (t: number) => number) {
  const mid = blank(bars.length);
  const up1 = blank(bars.length);
  const down1 = blank(bars.length);
  let ms = bars.length > 1 ? DAY : 1;
  for (let i = 1; i < bars.length; i++) {
    const dt = (bars[i]?.t ?? NaN) - (bars[i - 1]?.t ?? NaN);
    if (Number.isFinite(dt) && dt > 0) ms = Math.min(ms, dt);
  }
  let session = -Infinity;
  let whole = false;
  let volume = 0;
  let mean = 0;
  let square = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b || !Number.isFinite(b.t) || !Number.isFinite(b.h) || !Number.isFinite(b.l) || !Number.isFinite(b.c) || !Number.isFinite(b.v)) {
      continue;
    }
    const start = starts(b.t + ms - 1);
    if (start > session) {
      session = start;
      whole = i > 0 || b.t <= start;
      volume = mean = square = 0;
    }
    if (b.v > 0) {
      const by = (b.h + b.l + b.c) / 3 - mean;
      square += (by * by * b.v * volume) / (volume + b.v);
      volume += b.v;
      mean += (by * b.v) / volume;
    }
    if (!whole || !volume) continue;
    const far = Math.sqrt(Math.max(0, square) / volume);
    mid[i] = mean;
    up1[i] = mean + far;
    down1[i] = mean - far;
  }
  return { mid, up1, down1 };
}

/** Price-binned volume histogram with Point of Control (POC) and 70% Value Area. */
export interface Profile {
  lo: number;
  step: number;
  up: Float64Array;
  down: Float64Array;
  poc: number;
  high: number;
  low: number;
}

const VALUE_AREA = 0.7;

export function profile(bars: Bar[], from: number, to: number, rows: number): Profile | null {
  const bins = Math.max(1, Math.floor(rows));
  const traded = bars.filter(
    (b) =>
      b &&
      Number.isFinite(b.t) &&
      Number.isFinite(b.o) &&
      Number.isFinite(b.h) &&
      Number.isFinite(b.l) &&
      Number.isFinite(b.c) &&
      Number.isFinite(b.v) &&
      b.t >= from &&
      b.t < to &&
      b.v > 0 &&
      b.h >= b.l,
  );
  if (!traded.length) return null;
  let lo = Infinity;
  let hi = -Infinity;
  let sum = 0;
  for (const b of traded) {
    lo = Math.min(lo, b.l);
    hi = Math.max(hi, b.h);
    sum += b.v;
  }
  const step = (hi - lo) / bins;
  const row = (px: number) => (step > 0 ? Math.min(bins - 1, Math.max(0, Math.floor((px - lo) / step))) : 0);
  const up = new Float64Array(bins);
  const down = new Float64Array(bins);
  for (const { o, h, l, c, v } of traded) {
    const side = c >= o ? up : down;
    const [a, z] = [row(l), row(h)];
    for (let i = a; i <= z; i++) {
      const part = Math.max(0, Math.min(h, lo + (i + 1) * step) - Math.max(l, lo + i * step));
      side[i]! += a === z ? v : (v * part) / (h - l);
    }
  }
  const all = up.map((v, i) => v + down[i]!);
  const most = Math.max(...all) * (1 - 1e-6);
  let low = all.findIndex((v) => v >= most);
  let high = low;
  let held = all[low]!;
  while (high + 1 < bins && all[high + 1]! >= most) held += all[++high]!;
  const poc = lo + ((low + high + 1) / 2) * step;
  while (held < VALUE_AREA * sum && (low > 0 || high + 1 < bins)) {
    held += (all[high + 1] ?? -1) >= (all[low - 1] ?? -1) ? all[++high]! : all[--low]!;
  }
  return { lo, step, up, down, poc, high: lo + (high + 1) * step, low: lo + low * step };
}
