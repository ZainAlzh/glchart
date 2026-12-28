import {
  browserStore,
  Drawings,
  FIB,
  hit,
  levelsOf,
  Maker,
  move,
  parts,
  snap,
  strokes,
  type Drawing,
  type Kind,
  type Part,
  type Point,
} from "./drawings/index.ts";
import { MARK, MonteCarloField, type TouchStats } from "./fan/paths.ts";
import { formatClock, formatCompact, formatPct, formatPrice, formatProb } from "./format.ts";
import { density, mix, painter, type Paint, type Rgb } from "./gl.ts";
import { bollinger, dayStart, ema, profile, rsi, sma, supertrend, vwap } from "./indicators/studies.ts";
import { clamp, lerp, settle, Spring } from "./motion.ts";
import { fine, Scale, ticks, times, within, type Box } from "./scale.ts";
import { DARK_THEME, type Palette } from "./theme.ts";
import type { Bar, ChartOptions, ChartTelemetry, DepthBook, FanDisplayOptions, FanInput, IndicatorConfig, Look } from "./types.ts";
import { Words } from "./words.ts";

const AXIS_W = 74;
const FOOT_H = 26;
const HEAD_H = 28;
const RULER_W = 54;
const KDE_W = 46;
const RSI_H = 92;

interface ComputedIndicators {
  ema?: Float64Array;
  sma?: Float64Array;
  bollinger?: { mid: Float64Array; up: Float64Array; down: Float64Array };
  vwap?: { mid: Float64Array; up1: Float64Array; down1: Float64Array };
  supertrend?: { line: Float64Array; up: Uint8Array };
  rsi?: Float64Array;
}

export class GlChart {
  private host: HTMLDivElement;
  private glCanvas: HTMLCanvasElement;
  private txtCanvas: HTMLCanvasElement;
  private paint: Paint;
  private words: Words;
  private theme: Palette;
  private mode: "auto" | "webgl2" | "2d";
  private symbol: string;
  private timeZone: string;
  private logScale: boolean;
  private look: Look;
  private showVolume: boolean;
  private indCfg: IndicatorConfig;
  private fanCfg: Required<FanDisplayOptions>;
  private onTelemetry?: (t: ChartTelemetry) => void;

  private bars: Bar[] = [];
  private barMs = 5 * 60_000;
  private depth: DepthBook | null = null;
  private field = new MonteCarloField();
  private ind: ComputedIndicators = {};
  private drawings: Drawings;
  private maker = new Maker();
  private activeTool: Kind | null = null;
  private selectedId: string | null = null;

  private w = 800;
  private h = 500;
  private dpr = density();
  private resizeIdle: ReturnType<typeof setTimeout> | null = null;

  private mppSpring = new Spring(10_000, 18);
  private rightOffsetSpring = new Spring(220, 18);
  private loSpring = new Spring(90, 14);
  private hiSpring = new Spring(110, 14);
  private manualY = false;
  private manualX = false;

  private hover: { x: number; y: number; inside: boolean } = { x: 0, y: 0, inside: false };
  private hoverTouch: { stats: TouchStats; px: number; step: number } | null = null;
  private drag:
    | null
    | { kind: "pan"; startX: number; startY: number; startOffset: number; startLo: number; startHi: number }
    | { kind: "drawing"; id: string; part: Part; from: Point; base: Drawing } = null;
  private touches = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;

  private raf = 0;
  private lastTs = 0;
  private fpsSmooth = 60;
  private lastFrameMs = 0;
  private dirty = true;
  private destroyed = false;
  private off = new AbortController();
  private ro: ResizeObserver;

  constructor(
    private container: HTMLElement,
    options: ChartOptions = {},
  ) {
    this.theme = options.theme ?? DARK_THEME;
    this.mode = options.mode ?? "auto";
    this.symbol = options.symbol ?? "SIM-PERP";
    this.timeZone = options.timeZone ?? "UTC";
    this.logScale = options.logScale ?? false;
    this.look = options.look ?? "candles";
    this.showVolume = options.volume ?? true;
    this.indCfg = { ...options.indicators };
    this.fanCfg = {
      bands: options.fan?.bands ?? true,
      paths: options.fan?.paths ?? "normal",
      ruler: options.fan?.ruler ?? true,
      density: options.fan?.density ?? true,
    };
    this.activeTool = options.tool ?? null;
    this.onTelemetry = options.onTelemetry;
    this.drawings = new Drawings(browserStore, options.storagePrefix ?? "glchart.drawings.");
    this.drawings.on(() => this.requestDraw());

    this.host = document.createElement("div");
    Object.assign(this.host.style, {
      position: "relative",
      width: "100%",
      height: "100%",
      overflow: "hidden",
      userSelect: "none",
      touchAction: "none",
      background: rgbCss(this.theme.ground),
    });

    this.glCanvas = document.createElement("canvas");
    this.txtCanvas = document.createElement("canvas");
    for (const c of [this.glCanvas, this.txtCanvas]) {
      Object.assign(c.style, { position: "absolute", left: "0", top: "0", display: "block" });
      this.host.appendChild(c);
    }
    this.txtCanvas.style.pointerEvents = "none";
    this.container.appendChild(this.host);

    this.paint = painter(this.glCanvas, { mode: this.mode, onRestored: () => this.requestDraw() });
    this.words = new Words(this.txtCanvas, this.theme.fontFamily);

    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(this.host);
    this.bindEvents();
    this.onResize();
    this.requestDraw();
  }

  get backend(): "webgl2" | "2d" {
    return this.paint.backend;
  }

  setSymbol(symbol: string) {
    this.symbol = symbol;
    this.requestDraw();
  }

  setBars(bars: Bar[], resetView = false) {
    this.bars = bars.slice().sort((a, b) => a.t - b.t);
    if (this.bars.length >= 2) {
      let minStep = Infinity;
      for (let i = 1; i < Math.min(this.bars.length, 64); i++) {
        const dt = this.bars[i]!.t - this.bars[i - 1]!.t;
        if (dt > 0 && dt < minStep) minStep = dt;
      }
      if (Number.isFinite(minStep)) this.barMs = minStep;
    }
    this.recomputeIndicators();
    if (resetView || !this.manualX) this.fitX(resetView);
    if (resetView || !this.manualY) this.fitY(resetView);
    this.requestDraw();
  }

  updateBar(bar: Bar) {
    const last = this.bars.at(-1);
    if (!last || bar.t > last.t) this.bars.push(bar);
    else if (bar.t === last.t) this.bars[this.bars.length - 1] = bar;
    else return;
    this.recomputeIndicators();
    if (!this.manualY) this.fitY(false);
    this.requestDraw();
  }

  setFan(input: FanInput | null) {
    if (this.field.set(input)) {
      if (!this.manualY) this.fitY(false);
      this.requestDraw();
    }
  }

  setDepth(book: DepthBook | null) {
    this.depth = book;
    this.requestDraw();
  }

  setTheme(theme: Palette) {
    this.theme = theme;
    this.host.style.background = rgbCss(theme.ground);
    if (theme.fontFamily) this.words.setFontFamily(theme.fontFamily);
    this.requestDraw();
  }

  setLook(look: Look) {
    this.look = look;
    this.requestDraw();
  }

  setLogScale(log: boolean) {
    this.logScale = log;
    this.fitY(false);
    this.requestDraw();
  }

  setVolume(show: boolean) {
    this.showVolume = show;
    this.requestDraw();
  }

  setIndicators(cfg: Partial<IndicatorConfig>) {
    this.indCfg = { ...this.indCfg, ...cfg };
    this.recomputeIndicators();
    this.requestDraw();
  }

  setFanDisplay(cfg: Partial<FanDisplayOptions>) {
    this.fanCfg = { ...this.fanCfg, ...cfg };
    this.requestDraw();
  }

  setTool(tool: Kind | null) {
    this.activeTool = tool;
    this.maker.stop();
    if (tool) this.maker.begin(tool);
    this.glCanvas.style.cursor = tool ? "crosshair" : "grab";
    this.requestDraw();
  }

  undoDrawing() {
    this.drawings.undo();
  }

  redoDrawing() {
    this.drawings.redo();
  }

  clearDrawings() {
    this.drawings.clear(this.symbol);
    this.selectedId = null;
    this.requestDraw();
  }

  resetView() {
    this.manualX = false;
    this.manualY = false;
    this.fitX(false);
    this.fitY(false);
    this.requestDraw();
  }

  setMode(mode: "auto" | "webgl2" | "2d") {
    if (this.mode === mode) return;
    this.mode = mode;
    const oldPaint = this.paint;
    const fresh = document.createElement("canvas");
    Object.assign(fresh.style, { position: "absolute", left: "0", top: "0", display: "block" });
    this.host.replaceChild(fresh, this.glCanvas);
    oldPaint.close();
    this.glCanvas = fresh;
    this.off.abort();
    this.off = new AbortController();
    this.bindEvents();
    this.paint = painter(this.glCanvas, { mode: this.mode, onRestored: () => this.requestDraw() });
    this.paint.size(this.w, this.h, this.dpr, true);
    this.requestDraw();
  }

  /** Simulates a browser GPU context reset and automatic restoration (WebGL2 only). */
  simulateContextLoss(): boolean {
    if (this.paint.backend !== "webgl2") return false;
    const gl = this.glCanvas.getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_lose_context");
    if (!ext) return false;
    ext.loseContext();
    setTimeout(() => ext.restoreContext(), 180);
    return true;
  }

  getTelemetry(): ChartTelemetry {
    const s = this.paint.stats();
    return {
      backend: s.backend,
      fps: Math.round(this.fpsSmooth),
      frameMs: Number(this.lastFrameMs.toFixed(2)),
      fboBakes: s.fboBakes,
      fboBlits: s.fboBlits,
      heldFbos: s.heldFbos,
      bars: this.bars.length,
      paths: this.field.numPaths,
    };
  }

  /** Composites WebGL2 + 2D text layers into a single PNG data URL. */
  exportPNG(): string {
    this.render(false);
    const out = document.createElement("canvas");
    out.width = Math.round(this.w * this.dpr);
    out.height = Math.round(this.h * this.dpr);
    const ctx = out.getContext("2d");
    if (!ctx) return "";
    ctx.fillStyle = rgbCss(this.theme.ground);
    ctx.fillRect(0, 0, out.width, out.height);
    const glH = Math.min(out.height, this.glCanvas.height);
    ctx.drawImage(this.glCanvas, 0, 0, out.width, glH, 0, 0, out.width, glH);
    ctx.drawImage(this.txtCanvas, 0, 0, out.width, glH, 0, 0, out.width, glH);
    return out.toDataURL("image/png");
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    if (this.resizeIdle) clearTimeout(this.resizeIdle);
    this.off.abort();
    this.ro.disconnect();
    this.paint.close();
    this.host.remove();
  }

  private recomputeIndicators() {
    const closes = this.bars.map((b) => b.c);
    this.ind = {
      ema: this.indCfg.ema ? ema(closes, this.indCfg.ema) : undefined,
      sma: this.indCfg.sma ? sma(closes, this.indCfg.sma) : undefined,
      bollinger: this.indCfg.bollinger ? bollinger(closes, this.indCfg.bollinger.period, this.indCfg.bollinger.mult) : undefined,
      vwap: this.indCfg.vwap ? vwap(this.bars, dayStart) : undefined,
      supertrend: this.indCfg.supertrend ? supertrend(this.bars, this.indCfg.supertrend.period, this.indCfg.supertrend.mult) : undefined,
      rsi: this.indCfg.rsi ? rsi(closes, this.indCfg.rsi) : undefined,
    };
  }

  private layout(): { plot: Box; rsiBox: Box | null; rightEdge: number; rulerLeft: number } {
    const hasRsi = !!this.indCfg.rsi;
    const rsiH = hasRsi && this.h > 260 ? RSI_H : 0;
    const hasFan = !!this.field.input;
    const rulerW = hasFan && this.fanCfg.ruler ? RULER_W : 0;
    const plotW = Math.max(80, this.w - AXIS_W - rulerW);
    const plotH = Math.max(80, this.h - HEAD_H - FOOT_H - rsiH);
    const plot: Box = { x: 0, y: HEAD_H, w: plotW, h: plotH };
    const rsiBox = rsiH > 0 ? { x: 0, y: HEAD_H + plotH + 1, w: plotW, h: rsiH - 1 } : null;
    return { plot, rsiBox, rightEdge: plotW, rulerLeft: plotW };
  }

  private nowTime(): number {
    const last = this.bars.at(-1);
    return last ? last.t + this.barMs : Date.now();
  }

  private makeScale(): Scale {
    const { plot } = this.layout();
    const X = plot.x + plot.w - this.rightOffsetSpring.x;
    return new Scale(plot, X, this.nowTime(), Math.max(100, this.mppSpring.x), this.loSpring.x, this.hiSpring.x, this.logScale);
  }

  private fitX(instant: boolean) {
    const { plot } = this.layout();
    const fanRatio = this.field.input ? 0.34 : 0.08;
    const rightPx = Math.round(plot.w * fanRatio);
    const visibleBars = Math.min(Math.max(this.bars.length, 40), 110);
    const historyW = Math.max(120, plot.w - rightPx);
    const mpp = (visibleBars * this.barMs) / historyW;
    if (instant) {
      this.mppSpring.set(mpp);
      this.rightOffsetSpring.set(rightPx);
    } else {
      this.mppSpring.to = mpp;
      this.rightOffsetSpring.to = rightPx;
    }
  }

  private fitY(instant: boolean) {
    if (!this.bars.length) return;
    const { plot } = this.layout();
    const mpp = Math.max(100, this.mppSpring.to);
    const X = plot.x + plot.w - this.rightOffsetSpring.to;
    const now = this.nowTime();
    const fromT = now + (plot.x - X) * mpp;
    const toT = now + (plot.x + plot.w - X) * mpp;
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of this.bars) {
      if (b.t + this.barMs < fromT || b.t > toT) continue;
      if (b.l < lo) lo = b.l;
      if (b.h > hi) hi = b.h;
    }
    if (this.field.input) {
      const origin = this.field.input.originPrice;
      const p10 = this.field.edgeAtStep(0, this.field.steps);
      const p90 = this.field.edgeAtStep(3, this.field.steps);
      lo = Math.min(lo, origin * (1 + p10 / 100));
      hi = Math.max(hi, origin * (1 + p90 / 100));
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    const span = Math.max(hi - lo, Math.abs(hi) * 0.01 || 1);
    const pad = span * 0.14;
    const targetLo = this.logScale ? Math.max(lo - pad, lo * 0.5, 1e-6) : lo - pad;
    const targetHi = hi + pad;
    if (instant) {
      this.loSpring.set(targetLo);
      this.hiSpring.set(targetHi);
    } else {
      this.loSpring.to = targetLo;
      this.hiSpring.to = targetHi;
    }
  }

  private onResize() {
    const rect = this.host.getBoundingClientRect();
    this.w = Math.max(1, Math.round(rect.width));
    this.h = Math.max(1, Math.round(rect.height));
    this.dpr = density();
    this.paint.size(this.w, this.h, this.dpr, false);
    this.words.size(this.w, this.h, this.dpr, false);
    if (!this.manualX && this.bars.length) this.fitX(true);
    if (!this.manualY && this.bars.length) this.fitY(true);
    if (this.resizeIdle) clearTimeout(this.resizeIdle);
    this.resizeIdle = setTimeout(() => {
      if (this.destroyed) return;
      this.paint.size(this.w, this.h, this.dpr, true);
      this.words.size(this.w, this.h, this.dpr, true);
      this.requestDraw();
    }, 650);
    this.requestDraw();
  }

  private bindEvents() {
    const { signal } = this.off;
    const el = this.glCanvas;

    const ptOf = (e: PointerEvent | WheelEvent) => {
      const r = this.host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    el.addEventListener(
      "pointermove",
      (e) => {
        const pt = ptOf(e);
        this.hover = { x: pt.x, y: pt.y, inside: true };
        if (this.touches.has(e.pointerId)) {
          this.touches.set(e.pointerId, pt);
          if (this.touches.size === 2) {
            const [a, b] = [...this.touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            if (this.pinchDist > 0 && dist > 10) {
              const factor = this.pinchDist / dist;
              this.zoomAround((a.x + b.x) / 2, factor);
            }
            this.pinchDist = dist;
            return;
          }
        }
        const s = this.makeScale();
        if (this.drag) {
          if (this.drag.kind === "pan") {
            this.manualX = true;
            this.rightOffsetSpring.set(this.drag.startOffset - (pt.x - this.drag.startX));
            if (Math.abs(pt.y - this.drag.startY) > 4) {
              this.manualY = true;
              const dy = pt.y - this.drag.startY;
              if (this.logScale) {
                const startLo = Math.max(1e-9, this.drag.startLo);
                const startHi = Math.max(startLo * 1.0001, this.drag.startHi);
                const factor = Math.exp((dy / s.box.h) * Math.log(startHi / startLo));
                this.loSpring.set(startLo * factor);
                this.hiSpring.set(startHi * factor);
              } else {
                const delta = (dy / s.box.h) * (this.drag.startHi - this.drag.startLo);
                this.loSpring.set(this.drag.startLo + delta);
                this.hiSpring.set(this.drag.startHi + delta);
              }
            }
            if (!this.manualY) this.fitY(false);
          } else if (this.drag.kind === "drawing") {
            const cur = snap({ t: s.t(pt.x), px: s.px(pt.y) }, this.bars, { ...s, now: s.now }, 10);
            const updated = move(this.drag.base, this.drag.part, cur, this.drag.from, this.logScale);
            this.drawings.put(this.symbol, updated);
          }
          this.requestDraw();
          return;
        }
        if (this.activeTool) {
          const snapped = snap({ t: s.t(pt.x), px: s.px(pt.y) }, this.bars, { ...s, now: s.now }, 10);
          this.maker.hover(snapped);
        }
        this.updateHoverFan(s);
        this.requestDraw();
      },
      { signal },
    );

    el.addEventListener(
      "pointerleave",
      () => {
        this.hover.inside = false;
        this.field.lightCrossing(null);
        this.hoverTouch = null;
        this.requestDraw();
      },
      { signal },
    );

    el.addEventListener(
      "pointerdown",
      (e) => {
        el.setPointerCapture(e.pointerId);
        const pt = ptOf(e);
        this.touches.set(e.pointerId, pt);
        if (this.touches.size === 2) {
          const [a, b] = [...this.touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
          this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
          this.drag = null;
          return;
        }
        const s = this.makeScale();
        if (!within(s.box, pt.x, pt.y)) return;
        if (this.activeTool) {
          const snapped = snap({ t: s.t(pt.x), px: s.px(pt.y) }, this.bars, { ...s, now: s.now }, 10);
          const done = this.maker.press(snapped);
          if (done) {
            this.drawings.put(this.symbol, done);
            this.selectedId = done.id;
            this.activeTool = null;
            el.style.cursor = "grab";
          }
          this.requestDraw();
          return;
        }
        // Check drawing hit before panning
        let best: { d: Drawing; part: Part; gap: number } | null = null;
        for (const d of this.drawings.all(this.symbol)) {
          const h = hit(d, s, pt.x, pt.y, 7);
          if (h && (!best || h.gap < best.gap)) best = { d, part: h.part, gap: h.gap };
        }
        if (best) {
          this.selectedId = best.d.id;
          this.drag = { kind: "drawing", id: best.d.id, part: best.part, from: { t: s.t(pt.x), px: s.px(pt.y) }, base: best.d };
          el.style.cursor = "move";
          this.requestDraw();
          return;
        }
        this.selectedId = null;
        this.drag = {
          kind: "pan",
          startX: pt.x,
          startY: pt.y,
          startOffset: this.rightOffsetSpring.x,
          startLo: this.loSpring.x,
          startHi: this.hiSpring.x,
        };
        el.style.cursor = "grabbing";
      },
      { signal },
    );

    const endPointer = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (this.touches.size < 2) this.pinchDist = 0;
      if (this.drag) {
        this.drag = null;
        el.style.cursor = this.activeTool ? "crosshair" : "grab";
        this.requestDraw();
      }
    };
    el.addEventListener("pointerup", endPointer, { signal });
    el.addEventListener("pointercancel", endPointer, { signal });

    el.addEventListener(
      "dblclick",
      () => {
        this.resetView();
      },
      { signal },
    );

    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const pt = ptOf(e);
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey) {
          this.manualX = true;
          this.rightOffsetSpring.to += e.deltaX;
          if (!this.manualY) this.fitY(false);
          this.requestDraw();
          return;
        }
        const factor = Math.exp(clamp(e.deltaY, -120, 120) * 0.0028);
        this.zoomAround(pt.x, factor);
      },
      { signal, passive: false },
    );

    globalThis.window?.addEventListener(
      "keydown",
      (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
          e.preventDefault();
          if (e.shiftKey) this.redoDrawing();
          else this.undoDrawing();
        } else if (e.key === "Escape" && this.activeTool) {
          this.setTool(null);
        } else if ((e.key === "Backspace" || e.key === "Delete") && this.selectedId) {
          this.drawings.drop(this.symbol, this.selectedId);
          this.selectedId = null;
          this.requestDraw();
        }
      },
      { signal },
    );
  }

  private zoomAround(anchorX: number, factor: number) {
    const { plot } = this.layout();
    const oldMpp = this.mppSpring.to;
    const minMpp = this.barMs / 80;
    const maxMpp = this.barMs * 8;
    const newMpp = clamp(oldMpp * factor, minMpp, maxMpp);
    const oldX = plot.x + plot.w - this.rightOffsetSpring.to;
    const anchorTimeOffset = (anchorX - oldX) * oldMpp;
    const newX = anchorX - anchorTimeOffset / newMpp;
    this.manualX = true;
    this.mppSpring.to = newMpp;
    this.rightOffsetSpring.to = plot.x + plot.w - newX;
    if (!this.manualY) this.fitY(false);
    this.requestDraw();
  }

  private updateHoverFan(s: Scale) {
    const fan = this.field.input;
    if (!fan || !this.hover.inside || !within(s.box, this.hover.x, this.hover.y)) {
      this.field.lightCrossing(null);
      this.hoverTouch = null;
      return;
    }
    const x0 = s.x(fan.originTime);
    if (this.hover.x <= x0) {
      this.field.lightCrossing(null);
      this.hoverTouch = null;
      return;
    }
    const step = clamp(Math.ceil((s.t(this.hover.x) - fan.originTime) / fan.stepMs), 1, fan.steps);
    const px = s.px(this.hover.y);
    const movePct = (px / fan.originPrice - 1) * 100;
    const stats = this.field.lightCrossing(movePct, step);
    this.hoverTouch = stats ? { stats, px, step } : null;
  }

  private requestDraw() {
    this.dirty = true;
    if (!this.raf && !this.destroyed) {
      this.raf = requestAnimationFrame((ts) => this.tick(ts));
    }
  }

  private tick(ts: number) {
    this.raf = 0;
    if (this.destroyed) return;
    const dt = this.lastTs ? Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000)) : 1 / 60;
    this.lastTs = ts;
    this.fpsSmooth = this.fpsSmooth * 0.9 + (1 / dt) * 0.1;

    this.mppSpring.step(dt);
    this.rightOffsetSpring.step(dt);
    this.loSpring.step(dt);
    this.hiSpring.step(dt);
    this.field.step(dt);

    const settling = !this.mppSpring.done || !this.rightOffsetSpring.done || !this.loSpring.done || !this.hiSpring.done;
    const t0 = performance.now();
    this.render(settling);
    this.lastFrameMs = performance.now() - t0;
    this.dirty = false;

    this.onTelemetry?.(this.getTelemetry());
    if (settling || this.field.moving || this.dirty) {
      this.raf = requestAnimationFrame((next) => this.tick(next));
    }
  }

  private render(settling: boolean) {
    const p = this.paint;
    const w = this.words;
    const T = this.theme;
    const { plot, rsiBox, rightEdge, rulerLeft } = this.layout();
    const s = this.makeScale();

    p.begin();
    w.begin();

    // 1. Forward zone tint + now divider
    const nowX = clamp(s.X, plot.x, rightEdge);
    if (this.field.input && nowX < rightEdge) {
      const strips = 24;
      for (let i = 0; i < strips; i++) {
        const x0 = lerp(nowX, rightEdge, i / strips);
        const x1 = lerp(nowX, rightEdge, (i + 1) / strips);
        p.box(x0, plot.y, x1, plot.y + plot.h, T.ahead, lerp(0.85, 0.35, i / strips));
      }
    }
    if (s.X > plot.x && s.X < rightEdge) {
      p.box(s.X - 0.5, plot.y, s.X + 0.5, this.h - FOOT_H, T.line, 0.9);
    }

    // 2. Price & time grid + axis labels
    const yTicks = ticks(s.lo, s.hi, Math.max(4, Math.floor(plot.h / 64)));
    const dec = fine(yTicks);
    for (const val of yTicks) {
      const y = s.y(val);
      if (y < plot.y + 8 || y > plot.y + plot.h - 8) continue;
      p.box(plot.x, y - 0.5, rightEdge, y + 0.5, T.line, 0.45);
      w.put(formatPrice(val, dec), this.w - 8, y + 4, { size: 11, tint: T.soft, align: "right" });
    }
    const xTicks = times(s.t(plot.x), s.t(rightEdge), s.mpp, 92, this.timeZone);
    for (const t of xTicks.at) {
      const x = s.x(t);
      if (x < plot.x + 12 || x > rightEdge - 12) continue;
      p.box(x - 0.5, plot.y, x + 0.5, this.h - FOOT_H, T.line, 0.35);
      w.put(xTicks.write(t), x, this.h - 8, { size: 11, tint: T.soft, align: "center" });
    }
    p.box(0, HEAD_H - 0.5, this.w, HEAD_H + 0.5, T.line, 0.7);
    p.box(0, this.h - FOOT_H - 0.5, this.w, this.h - FOOT_H + 0.5, T.line, 0.8);
    p.box(this.w - AXIS_W - 0.5, HEAD_H, this.w - AXIS_W + 0.5, this.h - FOOT_H, T.line, 0.8);

    // 3. Plot clip region
    p.clip([plot.x, plot.y, plot.w, plot.h]);

    // 3a. Optional Volume Profile on left edge
    if (this.indCfg.volumeProfile && this.bars.length) {
      const prof = profile(this.bars, s.t(plot.x), s.t(Math.min(s.X, rightEdge)), 42);
      if (prof) {
        const totals = prof.up.map((v, i) => v + prof.down[i]!);
        const peak = Math.max(...totals, 1);
        const maxW = Math.min(96, plot.w * 0.16);
        for (let i = 0; i < totals.length; i++) {
          const y0 = s.y(prof.lo + (i + 1) * prof.step);
          const y1 = s.y(prof.lo + i * prof.step);
          const upW = (prof.up[i]! / peak) * maxW;
          const dnW = (prof.down[i]! / peak) * maxW;
          if (upW > 0.5) p.box(plot.x, y0 + 0.5, plot.x + upW, y1 - 0.5, T.rise, 0.22);
          if (dnW > 0.5) p.box(plot.x + upW, y0 + 0.5, plot.x + upW + dnW, y1 - 0.5, T.fall, 0.22);
        }
        const pocY = s.y(prof.poc);
        p.box(plot.x, pocY - 0.5, Math.min(s.X, rightEdge), pocY + 0.5, T.amber, 0.45);
      }
    }

    // 3b. Optional resting orderbook depth histogram beside now
    if (this.depth) {
      const maxSize = Math.max(1, ...this.depth.bids.map((b) => b.size), ...this.depth.asks.map((a) => a.size));
      const maxW = Math.min(68, plot.w * 0.12);
      const anchor = Math.min(s.X, rightEdge);
      for (const b of this.depth.bids) {
        const y = s.y(b.px);
        const barW = Math.sqrt(b.size / maxSize) * maxW;
        p.box(anchor - barW, y - 1.5, anchor, y + 1.5, T.rise, 0.24);
      }
      for (const a of this.depth.asks) {
        const y = s.y(a.px);
        const barW = Math.sqrt(a.size / maxSize) * maxW;
        p.box(anchor - barW, y - 1.5, anchor, y + 1.5, T.fall, 0.24);
      }
    }

    // 3c. Visible bars + volume
    const [from, to] = visibleRange(this.bars, this.barMs, s.t(plot.x), s.t(rightEdge));
    const barPx = this.barMs / s.mpp;
    if (this.showVolume) {
      let maxV = 0;
      for (let i = from; i < to; i++) maxV = Math.max(maxV, this.bars[i]!.v);
      if (maxV > 0) {
        const floor = plot.y + plot.h;
        const body = Math.max(1, barPx * 0.72);
        for (let i = from; i < to; i++) {
          const b = this.bars[i]!;
          const x = s.x(b.t) + barPx / 2;
          const h = (b.v / maxV) * plot.h * 0.14;
          p.box(x - body / 2, floor - h, x + body / 2, floor, b.c >= b.o ? T.rise : T.fall, 0.2);
        }
      }
    }

    // 3d. Overlay indicators behind candles
    if (this.ind.bollinger) {
      const xs: number[] = [];
      const ups: number[] = [];
      const dns: number[] = [];
      for (let i = from; i < to; i++) {
        const u = this.ind.bollinger.up[i]!;
        const d = this.ind.bollinger.down[i]!;
        if (!Number.isFinite(u) || !Number.isFinite(d)) continue;
        xs.push(s.x(this.bars[i]!.t) + barPx / 2);
        ups.push(s.y(u));
        dns.push(s.y(d));
      }
      p.band(xs, ups, dns, T.violet, 0.11);
      this.drawLineSeries(this.ind.bollinger.up, from, to, s, barPx, T.violet, 0.55, 1);
      this.drawLineSeries(this.ind.bollinger.down, from, to, s, barPx, T.violet, 0.55, 1);
      this.drawLineSeries(this.ind.bollinger.mid, from, to, s, barPx, T.violet, 0.35, 1);
    }
    if (this.ind.vwap) {
      this.drawLineSeries(this.ind.vwap.mid, from, to, s, barPx, T.amber, 0.85, 1.4);
      this.drawLineSeries(this.ind.vwap.up1, from, to, s, barPx, T.amber, 0.35, 1);
      this.drawLineSeries(this.ind.vwap.down1, from, to, s, barPx, T.amber, 0.35, 1);
    }
    if (this.ind.ema) this.drawLineSeries(this.ind.ema, from, to, s, barPx, T.accent, 0.9, 1.4);
    if (this.ind.sma) this.drawLineSeries(this.ind.sma, from, to, s, barPx, T.soft, 0.75, 1.2);
    if (this.ind.supertrend) {
      const { line, up } = this.ind.supertrend;
      for (let i = Math.max(from, 1); i < to; i++) {
        const a = line[i - 1]!;
        const b = line[i]!;
        if (!Number.isFinite(a) || !Number.isFinite(b) || up[i] !== up[i - 1]) continue;
        p.stroke(
          s.x(this.bars[i - 1]!.t) + barPx / 2,
          s.y(a),
          s.x(this.bars[i]!.t) + barPx / 2,
          s.y(b),
          1.5,
          up[i] ? T.rise : T.fall,
          0.85,
        );
      }
    }

    // 3e. Candles / OHLC bars / Line with device-pixel parity alignment
    const wickPx = Math.max(1, Math.round(this.dpr));
    const wickHalf = wickPx / (2 * this.dpr);
    const bodyTarget = barPx >= 3 ? Math.max(1, Math.min(barPx * 0.74, barPx - (barPx >= 6 ? 1.5 : 1))) : Math.max(0.6, barPx * 0.8);
    let prevPt: { x: number; y: number } | null = null;
    for (let i = from; i < to; i++) {
      const b = this.bars[i]!;
      const rawX = s.x(b.t) + barPx / 2;
      if (this.look === "line") {
        const pt = { x: rawX, y: s.y(b.c) };
        if (prevPt) p.stroke(prevPt.x, prevPt.y, pt.x, pt.y, 1.6, T.ink, 0.95);
        prevPt = pt;
        continue;
      }
      const col = b.c >= b.o ? T.rise : T.fall;
      const bodyPx = Math.max(wickPx, Math.round((bodyTarget * this.dpr - wickPx) / 2) * 2 + wickPx);
      const cx = ((wickPx & 1) === 0 ? Math.round(rawX * this.dpr) : Math.floor(rawX * this.dpr) + 0.5) / this.dpr;
      const half = bodyPx / (2 * this.dpr);
      if (this.look === "bars") {
        p.box(cx - wickHalf, s.y(b.h), cx + wickHalf, s.y(b.l), col, 0.95);
        p.box(cx - half, s.y(b.o) - 0.5, cx, s.y(b.o) + 0.5, col, 0.95);
        p.box(cx, s.y(b.c) - 0.5, cx + half, s.y(b.c) + 0.5, col, 0.95);
      } else {
        p.box(cx - wickHalf, s.y(b.h), cx + wickHalf, s.y(b.l), col, 0.85);
        const top = s.y(Math.max(b.o, b.c));
        const bot = s.y(Math.min(b.o, b.c));
        if (bot - top < 1) {
          const mid = (top + bot) / 2;
          p.box(cx - half, mid - 0.5, cx + half, mid + 0.5, col, 0.96);
        } else {
          p.box(cx - half, top, cx + half, bot, col, 0.96);
        }
      }
    }

    // 3f. GPU Monte Carlo Fan + quantile bands + KDE silhouette
    this.drawFan(s, plot, rightEdge, settling);

    // 3g. Drawings (persisted + active draft)
    const list = this.maker.draft ? [...this.drawings.all(this.symbol), this.maker.draft] : this.drawings.all(this.symbol);
    for (const d of list) this.drawAnnotation(d, s, d.id === this.selectedId || d === this.maker.draft);

    // 3h. Live price horizontal guide
    const latest = this.bars.at(-1);
    if (latest) {
      const py = s.y(latest.c);
      if (py >= plot.y && py <= plot.y + plot.h) {
        p.box(plot.x, py - 0.5, rightEdge, py + 0.5, latest.c >= latest.o ? T.rise : T.fall, 0.35);
      }
    }

    p.clip(null);

    // 4. Right-side Probability Profile Ruler
    if (this.field.input && this.fanCfg.ruler) {
      this.drawRuler(s, plot, rulerLeft);
    }

    // 5. Lower RSI sub-pane
    if (rsiBox && this.ind.rsi) {
      this.drawRsiPane(rsiBox, s, from, to, barPx);
    }

    // 6. Live price badge on right Y-axis
    if (latest) {
      const py = clamp(s.y(latest.c), plot.y + 10, plot.y + plot.h - 10);
      const col = latest.c >= latest.o ? T.rise : T.fall;
      p.box(this.w - AXIS_W + 2, py - 10, this.w - 2, py + 10, col, 0.95);
      w.put(formatPrice(latest.c, dec), this.w - 8, py + 4, { size: 11, weight: 600, tint: T.ground, align: "right" });
    }

    // 7. Crosshair + hover touch probability readout
    if (this.hover.inside && within(plot, this.hover.x, this.hover.y)) {
      p.box(plot.x, this.hover.y - 0.5, rightEdge, this.hover.y + 0.5, T.soft, 0.35);
      p.box(this.hover.x - 0.5, plot.y, this.hover.x + 0.5, this.h - FOOT_H, T.soft, 0.35);
      const hPx = s.px(this.hover.y);
      p.box(this.w - AXIS_W + 2, this.hover.y - 9, this.w - 2, this.hover.y + 9, T.ink, 0.9);
      w.put(formatPrice(hPx, dec), this.w - 8, this.hover.y + 4, { size: 11, weight: 600, tint: T.ground, align: "right" });
      const hTime = formatClock(s.t(this.hover.x), this.timeZone);
      const tw = w.width(hTime, 11, 600) + 12;
      p.box(this.hover.x - tw / 2, this.h - FOOT_H + 2, this.hover.x + tw / 2, this.h - 2, T.ink, 0.9);
      w.put(hTime, this.hover.x, this.h - 8, { size: 11, weight: 600, tint: T.ground, align: "center" });

      if (this.hoverTouch && this.field.input) {
        const { stats, px, step } = this.hoverTouch;
        const horizonMin = Math.round((step * this.field.input.stepMs) / 60_000);
        const label = `${formatProb(stats.share)} touch ${formatPrice(px, dec)} by +${horizonMin}m`;
        const sub =
          stats.medianStep !== null
            ? `median hit +${Math.round((stats.medianStep * this.field.input.stepMs) / 60_000)}m (${stats.ids.length}/${this.field.numPaths} paths)`
            : `0/${this.field.numPaths} paths`;
        const flipLeft = this.hover.x + 210 > rightEdge;
        const tx = this.hover.x + (flipLeft ? -10 : 10);
        const align: CanvasTextAlign = flipLeft ? "right" : "left";
        w.put(label, tx, this.hover.y - 18, { size: 12, weight: 600, tint: T.ink, align, clear: T.ground });
        w.put(sub, tx, this.hover.y - 4, { size: 11, weight: 450, tint: T.soft, align, clear: T.ground });
      }
    }

    // 8. Top header bar: symbol + OHLCV legend
    this.drawLegend(s, from, to, dec);

    p.end();
  }

  private drawLineSeries(vals: Float64Array, from: number, to: number, s: Scale, barPx: number, color: Rgb, alpha: number, width: number) {
    let px0 = NaN;
    let py0 = NaN;
    for (let i = from; i < to; i++) {
      const v = vals[i]!;
      if (!Number.isFinite(v)) {
        px0 = NaN;
        continue;
      }
      const x = s.x(this.bars[i]!.t) + barPx / 2;
      const y = s.y(v);
      if (Number.isFinite(px0)) this.paint.stroke(px0, py0, x, y, width, color, alpha);
      px0 = x;
      py0 = y;
    }
  }

  private drawFan(s: Scale, plot: Box, rightEdge: number, settling: boolean) {
    const fan = this.field.input;
    const t = this.field.threads;
    if (!fan || !t) return;
    const x0 = s.x(fan.originTime);
    if (x0 > rightEdge) return;

    const p = this.paint;
    const T = this.theme;
    const open = settle(this.field.open.raw);
    const clipX = Math.max(plot.x, x0);
    const clipW = clamp((rightEdge - clipX) * open, 0, Math.max(0, rightEdge - clipX));
    p.clip([clipX, plot.y, clipW, plot.h]);

    const stepPx = fan.stepMs / s.mpp;
    const xs: number[] = [];
    const ys: number[][] = [[], [], [], []];
    for (let k = 0; k < this.field.knotSteps.length; k++) {
      const x = x0 + this.field.knotSteps[k]! * stepPx;
      xs.push(x);
      for (let i = 0; i < 4; i++) ys[i]!.push(s.y(fan.originPrice * (1 + this.field.at(i, k) / 100)));
      if (x > rightEdge) break;
    }

    if (this.fanCfg.bands) {
      p.band(xs, ys[3]!, ys[0]!, T.fanBand, 0.16);
      p.band(xs, ys[2]!, ys[1]!, T.fanBand, 0.22);
    }

    if (this.fanCfg.paths !== "off" && stepPx >= 0.8) {
      const vivid = this.fanCfg.paths === "vivid";
      const baseAlpha = (vivid ? 0.055 : 0.036) * Math.min(4, Math.sqrt(1024 / Math.max(1, this.field.numPaths)));
      const tints: Array<readonly [Rgb, number]> = [];
      tints[MARK.out] = [T.fanLine, 0.01];
      tints[MARK.plain] = [T.fanLine, baseAlpha];
      tints[MARK.strand] = [T.fanLine, vivid ? 0.34 : 0.14];
      tints[MARK.down] = [T.fall, 0];
      tints[MARK.up] = [T.rise, 0];

      const hasLit = this.field.litIds !== null;
      const litIds = this.field.litIds;
      const shine = litIds ? litIds.length / Math.max(1, this.field.numPaths) : 0;
      const litAlpha = baseAlpha * 4.5 * Math.min(1, Math.sqrt(0.14 / Math.max(0.002, shine)));
      const lit =
        hasLit && litIds && litIds.length > 0
          ? [{ ids: litIds, tint: [this.field.litUp ? T.rise : T.fall, Math.min(0.85, litAlpha)] as const }]
          : undefined;

      p.threads(t, {
        x: x0,
        y: s.y(fan.originPrice),
        step: stepPx,
        percent: s.percent(fan.originPrice),
        log: s.log,
        turn: settle(this.field.morph.raw),
        width: vivid ? 0.9 : 0.72,
        tints,
        fade: 1,
        dim: hasLit ? 0.42 : 1,
        lit,
        settling,
      });
    }

    if (this.fanCfg.bands) {
      for (let i = 0; i < 4; i++) {
        const outer = i === 0 || i === 3;
        const arr = ys[i]!;
        for (let k = 1; k < xs.length; k++) {
          p.stroke(xs[k - 1]!, arr[k - 1]!, xs[k]!, arr[k]!, outer ? 1.2 : 0.9, T.fanLine, outer ? 0.65 : 0.32);
        }
      }
    }

    // Terminal KDE density silhouette at end of simulation horizon
    if (this.fanCfg.density) {
      const endX = x0 + fan.steps * stepPx;
      if (endX >= plot.x && endX <= rightEdge + KDE_W) {
        const bins = this.field.terminalDensity(56);
        const kdeBase = Math.min(endX, rightEdge - KDE_W - 2);
        p.box(kdeBase - 0.5, plot.y, kdeBase + 0.5, plot.y + plot.h, T.fanLine, 0.35);
        for (let i = 1; i < bins.length; i++) {
          const a = bins[i - 1]!;
          const b = bins[i]!;
          const y0 = s.y(fan.originPrice * (1 + b.movePct / 100));
          const y1 = s.y(fan.originPrice * (1 + a.movePct / 100));
          const wPx = b.weight * KDE_W;
          if (wPx > 0.5) p.box(kdeBase + 1, y0, kdeBase + 1 + wPx, y1, T.fanBand, 0.28);
          p.stroke(kdeBase + 1 + a.weight * KDE_W, y1, kdeBase + 1 + wPx, y0, 1.2, T.fanLine, 0.8);
        }
      }
    }

    if (fan.label && clipX + 120 < rightEdge) {
      this.words.put(fan.label, clipX + 8, plot.y + 16, { size: 11, weight: 500, tint: T.fanLine, clear: T.ground });
    }
    p.clip([plot.x, plot.y, plot.w, plot.h]);
  }

  private drawRuler(s: Scale, plot: Box, left: number) {
    const fan = this.field.input;
    if (!fan) return;
    const p = this.paint;
    const w = this.words;
    const T = this.theme;
    const x1 = left + RULER_W - 2;
    const wide = RULER_W - 8;
    p.box(left - 0.5, plot.y, left + 0.5, plot.y + plot.h, T.line, 0.7);
    p.clip([left, plot.y, RULER_W, plot.h]);
    w.put("Prob", x1, plot.y + 13, { size: 10, weight: 600, tint: T.quiet, align: "right" });

    const row = 3;
    for (let y = plot.y + 20; y < plot.y + plot.h - 2; y += row) {
      const movePct = (s.px(y + row / 2) / fan.originPrice - 1) * 100;
      const share = this.field.touchChance(movePct).share;
      if (share > 0.005) {
        const col = movePct >= 0 ? mix(T.fanBand, T.rise, 0.35) : mix(T.fanBand, T.fall, 0.35);
        p.box(x1 - wide * share, y, x1, y + row - 0.5, col, 0.55);
      }
    }
    if (this.hover.inside && this.hover.y > plot.y + 20 && this.hover.y < plot.y + plot.h) {
      const movePct = (s.px(this.hover.y) / fan.originPrice - 1) * 100;
      const share = this.field.touchChance(movePct).share;
      p.box(x1 - wide * share, this.hover.y - 0.75, x1, this.hover.y + 0.75, T.ink, 0.95);
      w.put(formatProb(share), x1 - 2, this.hover.y - 4, { size: 10, weight: 600, tint: T.ink, align: "right", clear: T.ground });
    }
    p.clip(null);
  }

  private drawRsiPane(box: Box, s: Scale, from: number, to: number, barPx: number) {
    const vals = this.ind.rsi;
    if (!vals) return;
    const p = this.paint;
    const w = this.words;
    const T = this.theme;
    const yOf = (v: number) => box.y + box.h - (clamp(v, 0, 100) / 100) * (box.h - 14) - 7;
    p.box(box.x, box.y - 0.5, this.w, box.y + 0.5, T.line, 0.9);
    p.clip([box.x, box.y, box.w, box.h]);
    p.box(box.x, yOf(70), box.x + box.w, yOf(30), T.violet, 0.06);
    for (const lvl of [30, 50, 70]) {
      const y = yOf(lvl);
      p.box(box.x, y - 0.5, box.x + box.w, y + 0.5, T.line, lvl === 50 ? 0.35 : 0.6);
    }
    let px0 = NaN;
    let py0 = NaN;
    let lastVal = NaN;
    for (let i = from; i < to; i++) {
      const v = vals[i]!;
      if (!Number.isFinite(v)) {
        px0 = NaN;
        continue;
      }
      lastVal = v;
      const x = s.x(this.bars[i]!.t) + barPx / 2;
      const y = yOf(v);
      if (Number.isFinite(px0)) p.stroke(px0, py0, x, y, 1.35, T.violet, 0.9);
      px0 = x;
      py0 = y;
    }
    p.clip(null);
    for (const lvl of [30, 70]) {
      w.put(String(lvl), this.w - 8, yOf(lvl) + 4, { size: 10, tint: T.quiet, align: "right" });
    }
    const label = Number.isFinite(lastVal) ? `RSI(${this.indCfg.rsi}) ${lastVal.toFixed(1)}` : `RSI(${this.indCfg.rsi})`;
    w.put(label, 10, box.y + 15, { size: 11, weight: 500, tint: T.violet });
  }

  private drawAnnotation(d: Drawing, s: Scale, active: boolean) {
    const p = this.paint;
    const w = this.words;
    const T = this.theme;
    const col = d.kind === "long" ? T.rise : d.kind === "short" ? T.fall : T.accent;
    const list = strokes(d, s);
    if (d.kind === "zone" && d.at.length >= 2) {
      const [a, b] = d.at as [Point, Point];
      p.box(s.x(a.t), s.y(a.px), s.x(b.t), s.y(b.px), col, 0.14);
    } else if ((d.kind === "long" || d.kind === "short") && d.at.length === 3) {
      const [entry, stop, target] = d.at as [Point, Point, Point];
      p.box(s.x(entry.t), s.y(entry.px), s.x(target.t), s.y(target.px), T.rise, 0.14);
      p.box(s.x(entry.t), s.y(entry.px), s.x(stop.t), s.y(stop.px), T.fall, 0.14);
    }
    for (const st of list) p.stroke(st.x0, st.y0, st.x1, st.y1, active ? 1.8 : 1.25, col, active ? 0.95 : 0.72);
    if (d.kind === "fib") {
      const lvls = levelsOf(d);
      const x = Math.min(s.x(d.at[0]!.t), s.x(d.at[1]!.t)) + 4;
      lvls.forEach((px, idx) => {
        w.put(`${(FIB[idx]! * 100).toFixed(1)}%`, x, s.y(px) - 3, { size: 10, tint: T.soft, clear: T.ground });
      });
    }
    if (active) {
      for (const h of parts(d, s)) {
        p.dot(h.x, h.y, 4, T.ground, 1);
        p.ring(h.x, h.y, 4.5, 1.5, col, 1);
      }
    }
  }

  private drawLegend(s: Scale, from: number, to: number, dec: number) {
    const w = this.words;
    const T = this.theme;
    let bar = this.bars.at(-1);
    if (this.hover.inside && this.bars.length) {
      const ht = s.t(this.hover.x);
      for (let i = to - 1; i >= from; i--) {
        if (this.bars[i]!.t <= ht) {
          bar = this.bars[i]!;
          break;
        }
      }
    }
    w.put(this.symbol, 10, 18, { size: 13, weight: 700, tint: T.ink });
    if (!bar) return;
    const chg = bar.o > 0 ? ((bar.c - bar.o) / bar.o) * 100 : 0;
    const text = `O ${formatPrice(bar.o, dec)}  H ${formatPrice(bar.h, dec)}  L ${formatPrice(bar.l, dec)}  C ${formatPrice(bar.c, dec)} (${formatPct(chg)})  V ${formatCompact(bar.v)}`;
    w.put(text, 10 + w.width(this.symbol, 13, 700) + 14, 18, { size: 11, tint: bar.c >= bar.o ? T.rise : T.fall });
  }
}

export function createChart(container: HTMLElement, options?: ChartOptions): GlChart {
  return new GlChart(container, options);
}

function visibleRange(bars: Bar[], barMs: number, from: number, to: number): [number, number] {
  const lower = (target: number) => {
    let a = 0;
    let b = bars.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (bars[m]!.t < target) a = m + 1;
      else b = m;
    }
    return a;
  };
  return [lower(from - barMs), lower(to)];
}

function rgbCss(c: Rgb): string {
  return `rgb(${c[0] | 0}, ${c[1] | 0}, ${c[2] | 0})`;
}
