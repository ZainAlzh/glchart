import type { Bar, DepthBook, FanInput } from "../src/index.ts";

/** Deterministic Mulberry32 PRNG for reproducible demo candles and Monte Carlo fans. */
function mulberry32(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand: () => number): number {
  const u = Math.max(1e-7, rand());
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Generates realistic jump-diffusion 5-minute OHLCV candles with clustered volatility. */
export function syntheticBars(count = 240, stepMs = 5 * 60_000, seed = 42): Bar[] {
  const rand = mulberry32(seed);
  const end = Math.floor(Date.UTC(2026, 11, 27, 16, 0, 0) / stepMs) * stepMs;
  const start = end - count * stepMs;
  const out: Bar[] = [];
  let px = 48_400;
  let vol = 0.0022;
  for (let i = 0; i < count; i++) {
    const t = start + i * stepMs;
    const z = gaussian(rand);
    vol = 0.92 * vol + 0.08 * (0.0018 + 0.0025 * Math.abs(z));
    const jump = rand() < 0.03 ? gaussian(rand) * 0.0065 : 0;
    const o = px;
    const ret = vol * z + jump;
    const c = Math.max(100, o * Math.exp(ret));
    const wickUp = Math.abs(gaussian(rand)) * vol * 0.65;
    const wickDn = Math.abs(gaussian(rand)) * vol * 0.65;
    const h = Math.max(o, c) * (1 + wickUp);
    const l = Math.min(o, c) * (1 - wickDn);
    const v = Math.round((120 + Math.abs(ret) * 95_000) * (0.6 + rand()));
    out.push({ t, o, h, l, c, v });
    px = c;
  }
  return out;
}

/** Generates `numPaths` correlated jump-diffusion forward paths in percent move space. */
export function syntheticFan(
  lastBar: Bar,
  stepMs = 5 * 60_000,
  steps = 24,
  numPaths = 1024,
  regime: "calm" | "stressed" = "calm",
  seed = 101,
): FanInput {
  const rand = mulberry32(seed);
  const paths = new Float32Array(numPaths * steps);
  const sigma = regime === "stressed" ? 0.0044 : 0.0022;
  const drift = regime === "stressed" ? -0.00018 : 0.00008;
  const jumpProb = regime === "stressed" ? 0.06 : 0.02;
  for (let p = 0; p < numPaths; p++) {
    let logRet = 0;
    const base = p * steps;
    for (let k = 0; k < steps; k++) {
      const shock = gaussian(rand) * sigma;
      const jump = rand() < jumpProb ? gaussian(rand) * sigma * 2.6 : 0;
      logRet += drift + shock + jump;
      paths[base + k] = (Math.exp(logRet) - 1) * 100;
    }
  }
  return {
    originTime: lastBar.t + stepMs,
    originPrice: lastBar.c,
    stepMs,
    steps,
    paths,
    label:
      regime === "stressed"
        ? `1,024-path GPU fan · elevated vol regime (2h)`
        : `1,024-path GPU fan · baseline regime (2h)`,
  };
}

export function syntheticDepth(mid: number, seed = 7): DepthBook {
  const rand = mulberry32(seed);
  const bids = Array.from({ length: 28 }, (_, i) => ({
    px: mid * (1 - (i + 1) * 0.0006),
    size: 40_000 + Math.pow(rand(), 2) * 900_000,
  }));
  const asks = Array.from({ length: 28 }, (_, i) => ({
    px: mid * (1 + (i + 1) * 0.0006),
    size: 40_000 + Math.pow(rand(), 2) * 900_000,
  }));
  return { bids, asks };
}
