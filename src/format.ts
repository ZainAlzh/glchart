export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Formats a price with adaptive precision based on magnitude or explicit decimals. */
export function formatPrice(px: number, decimals?: number): string {
  if (!Number.isFinite(px)) return "—";
  const d =
    decimals !== undefined
      ? Math.max(0, Math.min(8, decimals))
      : Math.abs(px) >= 1000
        ? 2
        : Math.abs(px) >= 10
          ? 2
          : Math.abs(px) >= 1
            ? 3
            : 4;
  return px.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

export function formatPct(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(digits)}%`;
}

export function formatProb(share: number): string {
  if (!Number.isFinite(share)) return "—";
  const p = Math.max(0, Math.min(1, share)) * 100;
  if (p < 0.5) return "<1%";
  if (p > 99.5) return ">99%";
  return `${Math.round(p)}%`;
}

export function formatCompact(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toFixed(0);
}

interface TimeFormatters {
  clock: Intl.DateTimeFormat;
  hour: Intl.DateTimeFormat;
  date: Intl.DateTimeFormat;
  month: Intl.DateTimeFormat;
  year: Intl.DateTimeFormat;
  hm: Intl.DateTimeFormat;
  ym: Intl.DateTimeFormat;
}

const fmtCache = new Map<string, TimeFormatters>();

function getFormatters(timeZone: string): TimeFormatters {
  let hit = fmtCache.get(timeZone);
  if (hit) return hit;
  if (fmtCache.size >= 32) fmtCache.clear();
  hit = {
    clock: new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }),
    hour: new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }),
    date: new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }),
    month: new Intl.DateTimeFormat("en-US", { timeZone, month: "short" }),
    year: new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }),
    hm: new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }),
    ym: new Intl.DateTimeFormat("en-US", { timeZone, month: "numeric" }),
  };
  fmtCache.set(timeZone, hit);
  return hit;
}

export function formatClock(t: number, timeZone = "UTC"): string {
  return getFormatters(timeZone).clock.format(t);
}

export function formatHour(t: number, timeZone = "UTC"): string {
  return getFormatters(timeZone).hour.format(t);
}

export function formatDate(t: number, timeZone = "UTC"): string {
  return getFormatters(timeZone).date.format(t);
}

export function isMidnight(t: number, timeZone = "UTC"): boolean {
  const s = getFormatters(timeZone).hm.format(t);
  return s === "00:00" || s === "24:00";
}

export function formatMonthOrYear(t: number, timeZone = "UTC"): string {
  const f = getFormatters(timeZone);
  return f.ym.format(t) === "1" ? f.year.format(t) : f.month.format(t);
}
