import { rgb, type Rgb } from "./gl.ts";

/** Semantic RGB palette used across WebGL2 shaders and 2D text labels. */
export interface Palette {
  /** Chart background color (used for text halos and export background). */
  ground: Rgb;
  /** Subtle tinted background for the forward simulation / forecast zone. */
  ahead: Rgb;
  /** Hairline dividers, axis borders, and grid lines. */
  line: Rgb;
  /** Primary high-contrast ink for live price tags and active labels. */
  ink: Rgb;
  /** Secondary text color for legends and axis ticks. */
  soft: Rgb;
  /** Muted text and faint auxiliary strokes. */
  quiet: Rgb;
  /** Upward / bullish / positive tone. */
  rise: Rgb;
  /** Downward / bearish / negative tone. */
  fall: Rgb;
  /** Base tint for Monte Carlo quantile bands. */
  fanBand: Rgb;
  /** Base tint for Monte Carlo paths and band boundary edges. */
  fanLine: Rgb;
  /** Highlight tint for interactive drawings and indicator accents. */
  accent: Rgb;
  /** Secondary indicator accent (e.g. VWAP / signal line). */
  amber: Rgb;
  /** Tertiary indicator accent (e.g. Bollinger / Supertrend). */
  violet: Rgb;
  /** Optional canvas font family override. */
  fontFamily?: string;
}

export const DARK_THEME: Palette = {
  ground: rgb("#0d1117"),
  ahead: rgb("#111b2a"),
  line: rgb("#212836"),
  ink: rgb("#e6edf3"),
  soft: rgb("#9aa6b6"),
  quiet: rgb("#5c6878"),
  rise: rgb("#2ecc71"),
  fall: rgb("#f05a5a"),
  fanBand: rgb("#3b82f6"),
  fanLine: rgb("#60a5fa"),
  accent: rgb("#38bdf8"),
  amber: rgb("#f59e0b"),
  violet: rgb("#a78bfa"),
};

export const LIGHT_THEME: Palette = {
  ground: rgb("#fbfbfc"),
  ahead: rgb("#edf3fb"),
  line: rgb("#dce2ea"),
  ink: rgb("#111827"),
  soft: rgb("#4b5563"),
  quiet: rgb("#8a94a6"),
  rise: rgb("#0f9d58"),
  fall: rgb("#d93838"),
  fanBand: rgb("#2563eb"),
  fanLine: rgb("#1d4ed8"),
  accent: rgb("#0284c7"),
  amber: rgb("#d97706"),
  violet: rgb("#7c3aed"),
};
