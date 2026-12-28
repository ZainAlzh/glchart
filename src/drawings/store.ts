import { POINTS, type Drawing, type Point } from "./kinds.ts";

/** Key-value backing store interface compatible with `localStorage` or in-memory maps. */
export interface Store {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function memoryStore(initial: Record<string, string> = {}): Store {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
  };
}

/** Browser `localStorage` wrapper that silently falls back to no-op in restricted/private contexts. */
export const browserStore: Store = {
  get(key: string): string | null {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Storage disabled or quota exceeded; drawings remain in memory for the session.
    }
  },
};

export const DEFAULT_STORAGE_PREFIX = "glchart.drawings.";
const MOST = 200;

function sound(x: unknown): x is Drawing {
  const d = (x ?? {}) as Partial<Drawing>;
  return (
    typeof d.id === "string" &&
    typeof d.kind === "string" &&
    Object.hasOwn(POINTS, d.kind) &&
    Array.isArray(d.at) &&
    d.at.length === POINTS[d.kind] &&
    d.at.every((p?: Partial<Point>) => Number.isFinite(p?.t) && Number.isFinite(p?.px) && p!.px! > 0) &&
    (d.words === undefined || typeof d.words === "string")
  );
}

interface Change {
  id: string;
  from: Drawing[];
  to: Drawing[];
}

/** Per-symbol drawing registry with undo/redo stacks and cross-tab storage synchronization. */
export class Drawings {
  private held = new Map<string, Drawing[]>();
  private done: Change[] = [];
  private undone: Change[] = [];
  private listeners = new Set<() => void>();

  constructor(
    private store: Store = browserStore,
    readonly prefix = DEFAULT_STORAGE_PREFIX,
  ) {}

  on(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private tell() {
    for (const fn of this.listeners) fn();
  }

  all(id: string): Drawing[] {
    let all = this.held.get(id);
    if (!all) this.held.set(id, (all = this.read(id)));
    return all;
  }

  put(id: string, d: Drawing) {
    if (!sound(d) || d.kind === "measure") return;
    const from = this.all(id);
    const i = from.findIndex((x) => x.id === d.id);
    if (JSON.stringify(from[i]) === JSON.stringify(d)) return;
    this.change(id, i < 0 ? [...from, d].slice(-MOST) : from.with(i, d));
  }

  hush(id: string, key: string) {
    this.beside(id, (all) => all.map((d) => (d.id === key ? { ...d, alert: false } : d)));
    this.keep(id, this.all(id));
  }

  heard(key: string) {
    if (!key.startsWith(this.prefix)) return;
    const id = key.slice(this.prefix.length);
    if (!this.held.has(id)) return;
    const named = (all: Drawing[]) => new Map(all.map((d) => [d.id, d]));
    const [was, now] = [named(this.all(id)), named(this.read(id))];
    const same = (k: string) => JSON.stringify(was.get(k)) === JSON.stringify(now.get(k));
    this.beside(id, (all) => [
      ...all.flatMap((d) => (same(d.id) ? d : (now.get(d.id) ?? []))),
      ...[...now.values()].filter((d) => !was.has(d.id) && !all.some((x) => x.id === d.id)),
    ]);
    this.tell();
  }

  private beside(id: string, f: (all: Drawing[]) => Drawing[]) {
    for (const c of [...this.done, ...this.undone]) if (c.id === id) [c.from, c.to] = [f(c.from), f(c.to)];
    this.held.set(id, f(this.all(id)));
  }

  drop(id: string, key: string) {
    const from = this.all(id);
    const to = from.filter((d) => d.id !== key);
    if (to.length < from.length) this.change(id, to);
  }

  clear(id: string) {
    if (this.all(id).length) this.change(id, []);
  }

  undo(): string | null {
    const c = this.done.pop();
    if (!c) return null;
    this.undone.push(c);
    return this.keep(c.id, c.from);
  }

  redo(): string | null {
    const c = this.undone.pop();
    if (!c) return null;
    this.done.push(c);
    return this.keep(c.id, c.to);
  }

  private change(id: string, to: Drawing[]) {
    this.done.push({ id, from: this.all(id), to });
    this.undone = [];
    this.keep(id, to);
  }

  private keep(id: string, all: Drawing[]): string {
    this.held.set(id, all);
    this.store.set(this.prefix + id, JSON.stringify(all));
    this.tell();
    return id;
  }

  private read(id: string): Drawing[] {
    try {
      const all: unknown = JSON.parse(this.store.get(this.prefix + id) ?? "[]");
      return Array.isArray(all) ? all.filter(sound).slice(-MOST) : [];
    } catch {
      return [];
    }
  }
}
