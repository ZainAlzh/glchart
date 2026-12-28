/** Critically-damped spring and timed easing primitives for chart animation. */

/** A spring with no overshoot. `quick` controls damping speed: ~10 is calm, ~25 tracks pointer input. */
export class Spring {
  v = 0;
  to: number;
  constructor(
    public x: number,
    private quick = 14,
  ) {
    this.to = x;
  }
  set(x: number) {
    this.x = this.to = x;
    this.v = 0;
  }
  step(dt: number) {
    if (QUIET) return this.set(this.to);
    const w = this.quick;
    const d = this.x - this.to;
    const e = Math.exp(-w * dt);
    const k = (this.v + w * d) * dt;
    this.x = this.to + (d + k) * e;
    this.v = (this.v - w * k) * e;
    if (this.done) this.set(this.to);
  }
  get done() {
    const least = 1e-6 * (1 + Math.abs(this.to));
    return Math.abs(this.x - this.to) < least && Math.abs(this.v) < 10 * least;
  }
}

/** Linear normalized timer from 0 to 1 over `ms` milliseconds. */
export class Run {
  private t = 1;
  constructor(private ms: number) {}
  start(ms = this.ms) {
    this.ms = Math.max(1, ms);
    this.t = 0;
  }
  finish() {
    this.t = 1;
  }
  step(dt: number) {
    if (this.t < 1) this.t = QUIET ? 1 : Math.min(1, this.t + (dt * 1000) / this.ms);
  }
  get raw() {
    return this.t;
  }
  get done() {
    return this.t >= 1;
  }
}

/** Quartic ease-out arrival curve. */
export const settle = (t: number) => 1 - (1 - clamp(t)) ** 4;
export const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Frame-rate independent exponential smoothing. */
export const near = (x: number, to: number, dt: number, quick = 14) =>
  Math.abs(to - x) < 1e-3 ? to : x + (to - x) * (1 - Math.exp(-quick * dt));

const media = typeof matchMedia === "undefined" ? null : matchMedia("(prefers-reduced-motion: reduce)");
export let QUIET = !!media?.matches;
media?.addEventListener?.("change", () => (QUIET = media.matches));
export const still = () => QUIET;
