import { clamp } from "../motion.ts";
import { levelsOf, type Drawing, type Kind } from "./kinds.ts";

export interface View {
  x(t: number): number;
  y(px: number): number;
  t(x: number): number;
  px(y: number): number;
}

interface Spot {
  x: number;
  y: number;
}

export interface Stroke {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  part?: number;
}

const FAR = 1e5;

export const CORNERS = [
  [0, 0],
  [1, 1],
  [0, 1],
  [1, 0],
] as const;

const FILLED: Partial<Record<Kind, readonly [number, number]>> = { zone: [0, 1], channel: [0, 1], long: [1, 2], short: [1, 2] };

const spots = (d: Drawing, view: View) => d.at.map((p) => ({ x: view.x(p.t), y: view.y(p.px) })) as [Spot, Spot, Spot];
const height = (s: Stroke, x: number) => s.y0 + ((s.y1 - s.y0) * (x - s.x0)) / (s.x1 - s.x0 || Infinity);

export function strokes(d: Drawing, view: View): Stroke[] {
  const [a, b, c] = spots(d, view);
  const line = (x0: number, y0: number, x1: number, y1: number, part?: number): Stroke => ({ x0, y0, x1, y1, part });
  switch (d.kind) {
    case "level":
      return [line(-FAR, a.y, FAR, a.y, 0)];
    case "moment":
      return [line(a.x, -FAR, a.x, FAR, 0)];
    case "ray": {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const [from, by] = Math.abs(dx) > Math.abs(dy) ? [a.x, dx] : [a.y, dy];
      const k = Math.max(1, (Math.sign(by) * FAR - from) / (by || 1));
      return [line(a.x, a.y, a.x + dx * k, a.y + dy * k)];
    }
    case "channel": {
      const edge = line(a.x, a.y, b.x, b.y);
      const off = c.y - height(edge, c.x);
      return [edge, line(a.x, a.y + off, b.x, b.y + off)];
    }
    case "fib":
      return levelsOf(d).map((px) => line(Math.min(a.x, b.x), view.y(px), FAR, view.y(px)));
    case "zone":
      return [line(a.x, a.y, b.x, a.y), line(a.x, b.y, b.x, b.y), line(a.x, a.y, a.x, b.y), line(b.x, a.y, b.x, b.y)];
    case "long":
    case "short":
      return [
        line(a.x, a.y, c.x, a.y),
        line(a.x, b.y, c.x, b.y, 1),
        line(a.x, c.y, c.x, c.y, 2),
        line(c.x, b.y, c.x, c.y, 3),
        line(a.x, b.y, a.x, c.y),
      ];
    case "note":
      return [];
    default:
      return [line(a.x, a.y, b.x, b.y)];
  }
}

export function parts(d: Drawing, view: View): Spot[] {
  const at = spots(d, view);
  const [a, b, c] = at;
  switch (d.kind) {
    case "level":
    case "moment":
      return [];
    case "zone":
      return CORNERS.map(([t, px]) => ({ x: at[t].x, y: at[px].y }));
    case "channel": {
      const s = strokes(d, view)[1]!;
      return [a, b, { x: (s.x0 + s.x1) / 2, y: (s.y0 + s.y1) / 2 }];
    }
    case "long":
    case "short":
      return [a, { x: a.x, y: b.y }, { x: a.x, y: c.y }, { x: c.x, y: a.y }];
    default:
      return at;
  }
}

export type Part = number | "body";
export interface Hit {
  part: Part;
  gap: number;
}

function away(s: Stroke, x: number, y: number): number {
  const [dx, dy] = [s.x1 - s.x0, s.y1 - s.y0];
  const k = clamp(((x - s.x0) * dx + (y - s.y0) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(s.x0 + dx * k - x, s.y0 + dy * k - y);
}

export function hit(d: Drawing, view: View, x: number, y: number, reach: number): Hit | null {
  const nearest = (all: Hit[]) => all.reduce((a, b) => (b.gap < a.gap ? b : a), { part: "body", gap: Infinity });
  const all = strokes(d, view);
  const line = nearest(all.map((s) => ({ part: s.part ?? "body", gap: away(s, x, y) })));
  const handle = nearest(parts(d, view).map((p, part) => ({ part, gap: Math.hypot(p.x - x, p.y - y) })));
  const gap = Math.min(line.gap, handle.gap);
  if (gap <= reach) return { part: handle.gap <= reach ? handle.part : line.part, gap };
  const [u, v] = (FILLED[d.kind] ?? []).map((i) => all[i]!);
  const inside = u && v && (x - u.x0) * (x - u.x1) <= 0 && (y - height(u, x)) * (y - height(v, x)) <= 0;
  return inside ? { part: "body", gap: reach } : null;
}
