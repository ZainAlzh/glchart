import { OPENS, type Threads } from "../gl.ts";
import { lerp, QUIET, Run, settle } from "../motion.ts";
import type { FanInput } from "../types.ts";

/** Quantile levels computed from simulated paths: 80% outer band (P10..P90), 50% inner band (P25..P75). */
export const QUANTILES = [0.1, 0.25, 0.75, 0.9] as const;

export const MARK = { out: 0, plain: 1, strand: 2, down: 3, up: 4 } as const;
const STRANDS = 40;

export interface TouchStats {
  /** Fraction of simulated paths that cross `movePct` at or before `upToStep`. */
  share: number;
  /** Median step index (1-indexed) at first crossing among crossing paths, or `null` if none. */
  medianStep: number | null;
  /** Indices of crossing paths (ready to pass to `Laid.lit` without re-baking the FBO). */
  ids: Uint16Array;
}

export interface DensityBin {
  /** Move in percent from `originPrice`. */
  movePct: number;
  /** Normalized density height in `[0, 1]`. */
  weight: number;
}

/**
 * Generic GPU-ready Monte Carlo fan model.
 *
 * Computes P10/P25/P75/P90 quantile bands with `sqrt(t)` step-0 opening, manages smooth GPU
 * morphing between path matrices, evaluates first-passage touch probabilities and terminal KDE
 * density silhouettes, and builds hover-lit path ID lists without mutating the base FBO.
 */
export class MonteCarloField {
  input: FanInput | null = null;
  numPaths = 0;
  steps = 0;
  /** Fractional step offsets `[0, (1/OPENS)^2, ..., 1, 2, ..., steps]`. */
  readonly knotSteps: number[] = [];
  private edges: Float32Array[] = [];
  private prevEdges: Float32Array[] | null = null;
  threads: Threads | null = null;
  readonly morph = new Run(520);
  readonly open = new Run(900);
  litIds: Uint16Array | null = null;
  litUp = true;
  private densityCache: { bins: number; data: DensityBin[] } | null = null;

  set(input: FanInput | null): boolean {
    if (input === this.input) return false;
    const first = !this.input || !input;
    const prevSteps = this.knotSteps.slice();
    const prevEdges = this.edges.length ? QUANTILES.map((_, i) => Float32Array.from(prevSteps, (_, k) => this.at(i, k))) : null;
    this.input = input;
    this.densityCache = null;
    this.litIds = null;
    this.knotSteps.length = 0;

    if (!input || !(input.steps >= 1) || input.paths.length < input.steps || input.paths.length % input.steps !== 0) {
      this.numPaths = 0;
      this.steps = 0;
      this.edges = [];
      this.prevEdges = null;
      this.threads = null;
      return true;
    }

    this.steps = input.steps;
    this.numPaths = input.paths.length / input.steps;
    this.buildQuantiles(input);
    this.prevEdges =
      first || !prevEdges || !prevSteps.length
        ? null
        : prevEdges.map((v) => Float32Array.from(this.knotSteps, (s) => interp(prevSteps, v, s)));
    this.updateThreads(input.paths, this.numPaths, this.steps);
    if (first) this.open.start();
    else this.morph.start();
    if (QUIET) this.rest();
    return true;
  }

  rest() {
    this.open.finish();
    this.morph.finish();
  }

  step(dt: number) {
    this.morph.step(dt);
    this.open.step(dt);
  }

  get moving(): boolean {
    return !!this.input && !(this.morph.done && this.open.done);
  }

  /** Interpolated quantile edge `i` (0=P10, 1=P25, 2=P75, 3=P90) at knot index `k` in percent. */
  at(i: number, k: number): number {
    const to = this.edges[i]?.[k] ?? 0;
    if (!this.prevEdges || this.morph.done) return to;
    return lerp(this.prevEdges[i]?.[k] ?? to, to, settle(this.morph.raw));
  }

  /** Interpolated quantile edge `i` at arbitrary fractional step `s` in `[0, steps]`. */
  edgeAtStep(i: number, s: number): number {
    const to = interp(this.knotSteps, this.edges[i] ?? [], s);
    if (!this.prevEdges || this.morph.done) return to;
    return lerp(interp(this.knotSteps, this.prevEdges[i] ?? [], s), to, settle(this.morph.raw));
  }

  /**
   * Computes first-passage probability of reaching `movePct` on or before `upToStep`
   * (positive moves test `>= movePct`, negative moves test `<= movePct`).
   */
  touchChance(movePct: number, upToStep = this.steps): TouchStats {
    const empty: TouchStats = { share: 0, medianStep: null, ids: new Uint16Array(0) };
    if (!this.input || this.numPaths === 0) return empty;
    const limit = Math.max(1, Math.min(this.steps, Math.round(upToStep)));
    const up = movePct >= 0;
    const { paths, steps } = this.input;
    const matched: number[] = [];
    const hitSteps: number[] = [];
    for (let p = 0; p < this.numPaths; p++) {
      const base = p * steps;
      for (let k = 0; k < limit; k++) {
        const v = paths[base + k]!;
        if (up ? v >= movePct : v <= movePct) {
          matched.push(p);
          hitSteps.push(k + 1);
          break;
        }
      }
    }
    if (!matched.length) return empty;
    hitSteps.sort((a, b) => a - b);
    const medianStep = hitSteps[hitSteps.length >> 1]!;
    return {
      share: matched.length / this.numPaths,
      medianStep,
      ids: Uint16Array.from(matched),
    };
  }

  /** Updates hover-lit crossing paths without mutating GPU thread marks or forcing an FBO re-bake. */
  lightCrossing(movePct: number | null, upToStep = this.steps): TouchStats | null {
    if (movePct === null || !this.input) {
      this.litIds = null;
      return null;
    }
    const stats = this.touchChance(movePct, upToStep);
    this.litIds = stats.ids;
    this.litUp = movePct >= 0;
    return stats;
  }

  /** Gaussian KDE silhouette of terminal moves at the final simulation step. */
  terminalDensity(bins = 64): DensityBin[] {
    if (!this.input || this.numPaths < 2) return [];
    if (this.densityCache && this.densityCache.bins === bins) return this.densityCache.data;
    const { paths, steps } = this.input;
    const ends = new Float64Array(this.numPaths);
    for (let p = 0; p < this.numPaths; p++) ends[p] = paths[p * steps + steps - 1]!;
    ends.sort();
    const lo = ends[Math.floor(this.numPaths * 0.01)]!;
    const hi = ends[Math.min(this.numPaths - 1, Math.ceil(this.numPaths * 0.99))]!;
    const span = hi - lo;
    if (!(span > 1e-6)) return [];
    const iqr = ends[Math.floor(this.numPaths * 0.75)]! - ends[Math.floor(this.numPaths * 0.25)]!;
    let mean = 0;
    for (let i = 0; i < ends.length; i++) mean += ends[i]!;
    mean /= ends.length;
    let varSum = 0;
    for (let i = 0; i < ends.length; i++) varSum += (ends[i]! - mean) ** 2;
    const std = Math.sqrt(varSum / ends.length);
    const bw = Math.max(span / 24, 0.9 * Math.min(std || span / 6, (iqr || span / 3) / 1.34) * this.numPaths ** -0.2);
    const inv2 = 0.5 / (bw * bw);
    const pad = bw * 1.5;
    const a = lo - pad;
    const b = hi + pad;
    const raw = new Float64Array(bins);
    let maxW = 0;
    for (let i = 0; i < bins; i++) {
      const x = a + ((b - a) * (i + 0.5)) / bins;
      let sum = 0;
      for (let j = 0; j < ends.length; j++) {
        const d = x - ends[j]!;
        if (Math.abs(d) < bw * 4) sum += Math.exp(-d * d * inv2);
      }
      raw[i] = sum;
      if (sum > maxW) maxW = sum;
    }
    const data: DensityBin[] = Array.from({ length: bins }, (_, i) => ({
      movePct: a + ((b - a) * (i + 0.5)) / bins,
      weight: maxW > 0 ? raw[i]! / maxW : 0,
    }));
    this.densityCache = { bins, data };
    return data;
  }

  private buildQuantiles(input: FanInput) {
    const { paths, steps } = input;
    const n = this.numPaths;
    this.knotSteps.push(0);
    for (let j = 1; j < OPENS; j++) this.knotSteps.push((j / OPENS) ** 2);
    for (let s = 1; s <= steps; s++) this.knotSteps.push(s);

    const stepQ = QUANTILES.map(() => new Float32Array(steps));
    const col = new Float32Array(n);
    for (let s = 0; s < steps; s++) {
      for (let p = 0; p < n; p++) col[p] = paths[p * steps + s]!;
      col.sort();
      for (let qi = 0; qi < QUANTILES.length; qi++) {
        const pos = QUANTILES[qi]! * (n - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(n - 1, lo + 1);
        stepQ[qi]![s] = lerp(col[lo]!, col[hi]!, pos - lo);
      }
    }

    this.edges = QUANTILES.map((_, qi) => {
      const out = new Float32Array(this.knotSteps.length);
      const firstVal = stepQ[qi]![0]!;
      out[0] = 0;
      for (let j = 1; j < OPENS; j++) out[j] = firstVal * (j / OPENS);
      for (let s = 0; s < steps; s++) out[OPENS + s] = stepQ[qi]![s]!;
      return out;
    });
  }

  private updateThreads(paths: Float32Array, n: number, steps: number) {
    const t = this.threads;
    const marks = new Uint8Array(n);
    const every = Math.max(1, Math.floor(n / STRANDS));
    for (let i = 0; i < n; i++) marks[i] = i % every === 0 ? MARK.strand : MARK.plain;
    if (!t || t.moves.length !== paths.length || t.steps !== steps) {
      this.threads = { moves: paths, was: null, steps, marks, turn: 0, marked: 1 };
      return;
    }
    const k = settle(this.morph.raw);
    const current = t.was && k < 1 ? t.was.map((v, i) => lerp(v, t.moves[i]!, k)) : t.moves;
    t.was = current === paths ? null : current;
    t.moves = paths;
    t.marks = marks;
    t.turn++;
    t.marked++;
  }
}

function interp(xs: number[], ys: ArrayLike<number>, x: number): number {
  const n = Math.min(xs.length, ys.length);
  if (n === 0) return 0;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let a = 0;
  let b = n - 1;
  while (a < b) {
    const m = (a + b) >> 1;
    if (xs[m]! < x) a = m + 1;
    else b = m;
  }
  const span = xs[a]! - xs[a - 1]!;
  const k = span > 0 ? (x - xs[a - 1]!) / span : 0;
  return ys[a - 1]! + (ys[a]! - ys[a - 1]!) * k;
}
