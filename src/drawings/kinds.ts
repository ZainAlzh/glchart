/** Interactive chart annotations anchored in `(time, price)` coordinates. */
export interface Point {
  t: number;
  px: number;
}

export const POINTS = {
  trend: 2,
  ray: 2,
  level: 1,
  moment: 1,
  zone: 2,
  channel: 3,
  fib: 2,
  measure: 2,
  long: 3,
  short: 3,
  note: 1,
  gate: 2,
} as const;

export type Kind = keyof typeof POINTS;
export const points = (kind: Kind): number => POINTS[kind];

export interface Drawing {
  id: string;
  kind: Kind;
  at: Point[];
  words?: string;
  shut?: boolean;
  alert?: boolean;
}

export const shifted = (px: number, from: number, to: number, log: boolean) => (log ? (px * to) / from : px + to - from);

export function straight(a: Point, b: Point, log = false): (t: number) => number {
  const k = (t: number) => (t - a.t) / (b.t - a.t || Infinity);
  return log ? (t) => a.px * (b.px / a.px) ** k(t) : (t) => a.px + (b.px - a.px) * k(t);
}

export function lineOf(d: Drawing, log = false): ((t: number) => number | null) | null {
  const [a, b] = d.at as [Point, Point];
  if (d.kind === "level") return () => a.px;
  if ((d.kind !== "trend" && d.kind !== "ray") || a.t === b.t) return null;
  const px = straight(a, b, log);
  if (d.kind === "ray" && b.t < a.t) return (t) => (t <= a.t ? px(t) : null);
  const from = Math.min(a.t, b.t);
  return (t) => (t >= from ? px(t) : null);
}

export const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618] as const;

export function levelsOf(d: Drawing, t = Math.max(...d.at.slice(0, 2).map((p) => p.t)), log = false): number[] {
  const [a, b, c] = d.at as [Point, Point, Point];
  if (d.kind === "fib") return FIB.map((k) => b.px + (a.px - b.px) * k);
  if (d.kind === "long" || d.kind === "short") return [a.px, b.px, c.px];
  if (d.kind !== "channel" || a.t === b.t || t < Math.min(a.t, b.t)) return [];
  const edge = straight(a, b, log);
  return [edge(t), shifted(c.px, edge(c.t), edge(t), log)];
}
