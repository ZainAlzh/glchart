import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TSC_BIN = resolve(ROOT, "node_modules/typescript/bin/tsc");

const CONSUMER_SOURCE = `
import {
  createChart,
  GlChart,
  DARK_THEME,
  LIGHT_THEME,
  MonteCarloField,
  Drawings,
  memoryStore,
  painter,
  Words,
  Scale,
  Spring,
  ema,
  bollinger,
  rsi,
  profile,
  formatPrice,
  type Bar,
  type ChartOptions,
  type ChartTelemetry,
  type FanInput,
  type Palette,
  type Drawing,
  type Kind,
  type Paint,
} from "@cohorra/glchart";

export function verifyConsumer(container: HTMLElement): GlChart {
  const theme: Palette = DARK_THEME;
  const alt: Palette = LIGHT_THEME;
  void alt;

  const options: ChartOptions = {
    symbol: "BTC-PERP",
    theme,
    indicators: { ema: 20, bollinger: { period: 20, mult: 2 }, volumeProfile: true, rsi: 14 },
    fan: { bands: true, paths: "normal", ruler: true, density: true },
    onTelemetry: (_t: ChartTelemetry) => {},
  };

  const chart = createChart(container, options);
  const bars: Bar[] = [{ t: 1_700_000_000_000, o: 100, h: 105, l: 98, c: 103, v: 420 }];
  chart.setBars(bars, true);

  const fan: FanInput = {
    originTime: bars[0]!.t + 60_000,
    originPrice: bars[0]!.c,
    stepMs: 60_000,
    steps: 2,
    paths: new Float32Array([0.01, 0.02, -0.01, -0.02]),
  };
  chart.setFan(fan);

  const closes = bars.map((b) => b.c);
  const e = ema(closes, 1);
  const b = bollinger(closes, 1, 2);
  const r = rsi(closes, 1);
  const p = profile(bars, 0, bars.length, 10);
  const priceLabel: string = formatPrice(e[0] ?? b.mid[0] ?? r[0] ?? p?.poc ?? 100);
  void priceLabel;

  const field = new MonteCarloField();
  field.set(fan);

  const store = memoryStore();
  const drawings = new Drawings(store);
  const list: readonly Drawing[] = drawings.all("BTC-PERP");
  const kind: Kind = "trend";
  void list;
  void kind;

  const scale = new Scale({ x: 0, y: 0, w: 800, h: 400 }, 400, bars[0]!.t, 1000, 90, 110, false);
  const spring = new Spring(0);
  void scale;
  void spring;
  void painter;
  void Words;
  const _checkPaintType = (pt: Paint) => pt.stats();
  void _checkPaintType;

  return chart;
}
`;

const tmp = mkdtempSync(join(tmpdir(), "glchart-consumer-types-"));
try {
  const pkgDir = join(tmp, "node_modules", "@cohorra", "glchart");
  mkdirSync(pkgDir, { recursive: true });
  cpSync(join(ROOT, "package.json"), join(pkgDir, "package.json"));
  cpSync(join(ROOT, "dist"), join(pkgDir, "dist"), { recursive: true });

  writeFileSync(join(tmp, "package.json"), JSON.stringify({ name: "consumer-check", private: true, type: "module" }, null, 2));
  writeFileSync(join(tmp, "consumer.ts"), CONSUMER_SOURCE);

  const configs = [
    {
      name: "nodenext",
      file: "tsconfig.nodenext.json",
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
      },
    },
    {
      name: "bundler",
      file: "tsconfig.bundler.json",
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
      },
    },
  ];

  for (const cfg of configs) {
    const cfgPath = join(tmp, cfg.file);
    writeFileSync(cfgPath, JSON.stringify({ compilerOptions: cfg.compilerOptions, include: ["consumer.ts"] }, null, 2));
    execFileSync(process.execPath, [TSC_BIN, "-p", cfgPath, "--noEmit"], {
      cwd: tmp,
      stdio: "inherit",
    });
    console.log(`verify-consumer-types: ${cfg.name} OK (0 errors)`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
