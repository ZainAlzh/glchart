import { clamp } from "../motion.ts";
import type { Bar } from "../types.ts";
import { POINTS, shifted, straight, type Drawing, type Kind, type Point } from "./kinds.ts";
import { CORNERS, type Part, type View } from "./screen.ts";

const between = (v: number, a: number, b: number) => clamp(v, Math.min(a, b), Math.max(a, b));
const sideOf = (kind: Kind) => (kind === "long" ? 1 : -1);

/** Snaps a pointer coordinate to the nearest OHLC price of the bar underneath if within `reach` px. */
export function snap(p: Point, bars: Bar[], view: View & { now: number }, reach: number): Point {
  const i = bars.findLastIndex((b) => b.t <= p.t);
  const b = bars[i];
  if (!b) return p;
  const long = Math.min((bars[i + 1]?.t ?? Infinity) - b.t, b.t - (bars[i - 1]?.t ?? -Infinity));
  if (!Number.isFinite(long) || p.t >= b.t + long) return p;
  const gap = (px: number) => Math.abs(view.y(px) - view.y(p.px));
  const px = [b.o, b.h, b.l, b.c].reduce((a, v) => (gap(v) < gap(a) ? v : a));
  return gap(px) <= reach ? { t: Math.min(b.t + long / 2, view.now), px } : p;
}

export const move = (d: Drawing, part: Part, to: Point, from: Point, log = false): Drawing =>
  d.shut ? d : { ...d, at: taken(d, part, to, from, log) };

function taken({ kind, at }: Drawing, part: Part, to: Point, from: Point, log: boolean): Point[] {
  const [a, b, c] = at as [Point, Point, Point];
  const along = (p: Point) => ({ t: p.t + to.t - from.t, px: shifted(p.px, from.px, to.px, log) });
  if (kind === "level") return [{ t: a.t, px: part === "body" ? along(a).px : to.px }];
  if (kind === "moment") return [{ t: part === "body" ? along(a).t : to.t, px: a.px }];
  if (part === "body") return at.map(along);
  switch (kind) {
    case "zone": {
      const [t, px] = CORNERS[part]!;
      return at.map((p, i) => ({ t: i === t ? to.t : p.t, px: i === px ? to.px : p.px }));
    }
    case "gate":
      return at.map((p, i) => (i === part ? { t: p.t, px: to.px } : p));
    case "channel": {
      if (part === 2) return [a, b, to];
      const [u, v] = part === 0 ? [to, b] : [a, to];
      const t = between(c.t, u.t, v.t);
      return [u, v, { t, px: shifted(c.px, straight(a, b, log)(c.t), straight(u, v, log)(t), log) }];
    }
    case "long":
    case "short": {
      const side = sideOf(kind);
      const end = part === 3 ? Math.max(a.t, to.t) : c.t;
      return [
        part === 0 ? { t: Math.min(c.t, to.t), px: between(to.px, b.px, c.px) } : a,
        { t: end, px: part === 1 ? side * Math.min(side * a.px, side * to.px) : b.px },
        { t: end, px: part === 2 ? side * Math.max(side * a.px, side * to.px) : c.px },
      ];
    }
    default:
      return at.map((p, i) => (i === part ? to : p));
  }
}

function placed(kind: Kind, a: Point, b = a, c?: Point): Point[] {
  if (POINTS[kind] === 1) return [a];
  if (kind === "gate") return [a, { t: a.t, px: b.px }];
  if (kind === "channel") return [a, b, c ?? b];
  if (kind !== "long" && kind !== "short") return [a, b];
  const side = sideOf(kind);
  const far = (p?: Point) => p && Math.abs(p.px - a.px);
  const [lose, win] = (side * (b.px - a.px) > 0 ? [c, b] : [b, c]).map(far);
  const risk = lose ?? win! / 2;
  const t = Math.max(a.t, (c ?? b).t);
  return [a, { t, px: a.px - side * risk }, { t, px: a.px + side * (win ?? 2 * risk) }];
}

export class Maker {
  draft: Drawing | null = null;
  private making: { id: string; kind: Kind } | null = null;
  private pressed: Point[] = [];

  begin(kind: Kind) {
    this.stop();
    this.making = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), kind };
  }

  stop() {
    this.draft = this.making = null;
    this.pressed = [];
  }

  hover(p: Point) {
    if (!this.making) return;
    const [a = p, b, c] = [...this.pressed, p];
    this.draft = { ...this.making, at: placed(this.making.kind, a, b, c) };
  }

  press(p: Point): Drawing | null {
    const last = this.pressed.at(-1);
    if (!this.making || (last?.t === p.t && last.px === p.px)) return null;
    this.hover(p);
    this.pressed.push(p);
    if (this.pressed.length < POINTS[this.making.kind]) return null;
    const { draft } = this;
    this.stop();
    return draft;
  }
}
