import { DAY, formatClock, formatDate, formatHour, formatMonthOrYear, HOUR, isMidnight, MINUTE } from "./format.ts";

/** Axis-aligned screen rectangle in CSS pixels. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const within = (b: Box, x: number, y: number) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;

/**
 * Bidirectional coordinate transform between `(time, price)` and screen pixels.
 * Time advances at one constant rate across both historical bars and forward simulations.
 */
export class Scale {
  private a: number;
  private k: number;
  readonly lo: number;
  readonly hi: number;
  constructor(
    readonly box: Box,
    /** Screen X coordinate of `now`. */
    readonly X: number,
    readonly now: number,
    /** Milliseconds per CSS pixel. */
    readonly mpp: number,
    lo: number,
    hi: number,
    readonly log: boolean,
  ) {
    const safeLo = log ? Math.max(lo, 1e-12) : lo;
    const safeHi = log ? Math.max(hi, safeLo * (1 + 1e-9)) : Math.max(hi, safeLo + 1e-12);
    this.lo = safeLo;
    this.hi = safeHi;
    this.a = log ? Math.log(safeLo) : safeLo;
    const span = (log ? Math.log(safeHi) : safeHi) - this.a;
    this.k = box.h / (span > 0 ? span : 1);
  }
  x = (t: number) => this.X + (t - this.now) / this.mpp;
  t = (x: number) => this.now + (x - this.X) * this.mpp;
  y = (px: number) => this.box.y + this.box.h - ((this.log ? Math.log(Math.max(px, 1e-12)) : px) - this.a) * this.k;
  px = (y: number) => {
    const v = this.a + (this.box.y + this.box.h - y) / this.k;
    return this.log ? Math.exp(v) : v;
  };
  /** CSS pixels per 1% move from `from` (linear in price on linear scale, constant in log space on log scale). */
  percent = (from: number) => (this.log ? this.k / 100 : (this.k * Math.max(from, 1e-12)) / 100);
}

/** Human-friendly axis ticks (~`want` ticks across `[lo, hi]`). */
export function ticks(lo: number, hi: number, want: number): number[] {
  const span = hi - lo;
  if (!(span > 0) || !Number.isFinite(span)) return [];
  const raw = span / Math.max(1, want);
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw * (1 - 1e-9)) ?? p * 10;
  const out: number[] = [];
  const first = Math.ceil(lo / step - 1e-9);
  for (let i = first; i * step <= hi + step * 1e-9 && out.length < 256; i++) out.push(i * step || 0);
  return out;
}

/** Minimum decimal places needed to distinguish adjacent ticks cleanly. */
export function fine(at: number[]): number {
  const step = at.length > 1 ? Math.abs(at[1]! - at[0]!) : 1;
  if (!(step > 0) || !Number.isFinite(step)) return 2;
  const odd = (x: number) => Math.abs(x - Math.round(x)) > 1e-6 * Math.abs(x);
  let d = 0;
  while (d < 8 && odd(step * 10 ** d)) d++;
  return d;
}

const STEP = [1, 5, 15, 30, 60, 120, 240, 360, 720, 1440, 2880, 10_080, 20_160].map((m) => m * MINUTE);
const MONTHS = [1, 3, 6, 12, 24, 60];
const MONTH = 30.437 * DAY;

/** Timezone-aware X-axis ticks spaced at least `gap` CSS pixels apart. */
export function times(from: number, to: number, msPerPx: number, gap: number, timeZone = "UTC") {
  if (!(to > from) || !(msPerPx > 0)) {
    return { at: [] as number[], write: (t: number) => formatClock(t, timeZone), days: false };
  }
  const far = Math.max(1, gap) * msPerPx;
  const step = STEP.find((s) => s >= far);
  const months = MONTHS.find((n) => n * MONTH >= far) ?? MONTHS.at(-1)!;
  const at: number[] = [];
  for (let i = Math.floor((from + zoneOffset(from, timeZone)) / (step ?? months * MONTH)); at.length < 256; i++) {
    const local = step ? i * step : Date.UTC(1970, i * months);
    const t = local - zoneOffset(local - zoneOffset(to, timeZone), timeZone);
    if (t >= to) break;
    if (t >= from) at.push(t);
  }
  const days = !step || step >= DAY;
  const write = (t: number) =>
    !step
      ? formatMonthOrYear(t, timeZone)
      : days || isMidnight(t, timeZone)
        ? formatDate(t, timeZone)
        : step >= HOUR
          ? formatHour(t, timeZone)
          : formatClock(t, timeZone);
  return { at, write, days };
}

const MAX_TZ_CACHE = 2048;
const tzParts = new Map<string, Intl.DateTimeFormat>();
const tzOffsets = new Map<string, number>();

function zoneOffset(t: number, timeZone: string): number {
  if (timeZone === "UTC" || timeZone === "Etc/UTC") return 0;
  const hourKey = `${timeZone}:${Math.floor(t / HOUR)}`;
  const cached = tzOffsets.get(hourKey);
  if (cached !== undefined) return cached;
  let fmt = tzParts.get(timeZone);
  if (!fmt) {
    if (tzParts.size >= 32) tzParts.clear();
    fmt = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
    tzParts.set(timeZone, fmt);
  }
  const token = fmt.formatToParts(t).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const [, h = "0", m = "0"] = /GMT([+-]\d+):?(\d+)?/.exec(token) ?? [];
  const offset = (+h * 60 + Math.sign(+h || 1) * +m) * MINUTE;
  if (tzOffsets.size >= MAX_TZ_CACHE) tzOffsets.clear();
  tzOffsets.set(hourKey, offset);
  return offset;
}

/**
 * 1D non-overlapping label solver: pushes colliding vertical label positions apart
 * while keeping each block centered on its target mean within `[from, to]`.
 */
export function apart(at: number[], size: number, from: number, to: number): number[] {
  const order = at.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  const blocks: Array<{ sum: number; items: number[] }> = [];
  const top = (b: (typeof blocks)[number]) => {
    const tall = b.items.length * size;
    return Math.max(from, Math.min(to - tall, b.sum / b.items.length - tall / 2));
  };
  for (const { y, i } of order) {
    blocks.push({ sum: y, items: [i] });
    while (blocks.length > 1 && top(blocks.at(-2)!) + blocks.at(-2)!.items.length * size > top(blocks.at(-1)!)) {
      const b = blocks.pop()!;
      const a = blocks.at(-1)!;
      a.sum += b.sum;
      a.items.push(...b.items);
    }
  }
  const out = new Array<number>(at.length);
  for (const b of blocks) b.items.forEach((i, k) => (out[i] = top(b) + (k + 0.5) * size));
  return out;
}
