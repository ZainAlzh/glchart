import type { Box } from "./scale.ts";

/** Supported multi-pane grid counts. */
export const SHAPES = [1, 2, 3, 4, 6, 8] as const;
export type Shape = (typeof SHAPES)[number];

/** Normalized `[0, 1]` split ratios for columns and rows. */
export interface Splits {
  cols: number[];
  rows: number[];
}

/** Interactive divider seam between adjacent chart panes. */
export interface Seam {
  box: Box;
  across: boolean;
  i: number;
}

const COLS: Record<Shape, number> = { 1: 1, 2: 2, 3: 2, 4: 2, 6: 3, 8: 4 };
const ROWS: Record<Shape, number> = { 1: 1, 2: 1, 3: 2, 4: 2, 6: 2, 8: 2 };

export const even = (n: Shape): Splits => ({
  cols: n === 3 ? [0.62] : Array.from({ length: COLS[n] - 1 }, (_, i) => (i + 1) / COLS[n]),
  rows: Array.from({ length: ROWS[n] - 1 }, (_, i) => (i + 1) / ROWS[n]),
});

export const GRIP = 4;

export function shaped(n: Shape, { cols, rows }: Splits, w: number, h: number): { boxes: Box[]; seams: Seam[] } {
  const xs = [0, ...cols.map((c) => Math.round(c * w)), w];
  const ys = [0, ...rows.map((r) => Math.round(r * h)), h];
  const cell = (c: number, r: number, tall = 1): Box => {
    const [x, y] = [xs[c]! + (c ? 1 : 0), ys[r]! + (r ? 1 : 0)];
    return { x, y, w: Math.max(0, xs[c + 1]! - x), h: Math.max(0, ys[r + tall]! - y) };
  };
  const boxes =
    n === 3 ? [cell(0, 0, 2), cell(1, 0), cell(1, 1)] : Array.from({ length: n }, (_, i) => cell(i % COLS[n], Math.floor(i / COLS[n])));
  const seams: Seam[] = [
    ...cols.map((_, i): Seam => ({ box: { x: xs[i + 1]! - GRIP, y: 0, w: 2 * GRIP, h }, across: true, i })),
    ...rows.map((_, i): Seam => {
      const x = n === 3 ? xs[1]! : 0;
      return { box: { x, y: ys[i + 1]! - GRIP, w: w - x, h: 2 * GRIP }, across: false, i };
    }),
  ];
  return { boxes, seams };
}

export function parted(at: number[], i: number, to: number, least: number): number[] {
  const out = at.slice();
  const [lo, hi] = [(at[i - 1] ?? 0) + least, (at[i + 1] ?? 1) - least];
  out[i] = Math.max(lo, Math.min(hi, to));
  return out;
}
