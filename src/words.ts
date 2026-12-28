import { roomy, type Rgb } from "./gl.ts";

/** Text styling options for the crisp 2D canvas overlay above WebGL2. */
export interface Say {
  size?: number;
  weight?: number;
  tint: Rgb;
  a?: number;
  align?: CanvasTextAlign;
  /** Optional halo stroke color keeping text legible over dense graphics. */
  clear?: Rgb;
}

const MAX_WIDTHS = 4000;
const DEFAULT_FONT = 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

export class Words {
  private c: CanvasRenderingContext2D;
  private w = 1;
  private h = 1;
  private curFont = "";
  private curAlign: CanvasTextAlign | "" = "";
  private curFill = "";
  private curStroke = "";
  private curHalo = false;
  private widths = new Map<string, number>();
  private family: string;

  constructor(
    private canvas: HTMLCanvasElement,
    fontFamily = DEFAULT_FONT,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D text overlay context unavailable");
    this.c = ctx;
    this.family = fontFamily;
    void globalThis.document?.fonts?.ready?.then(() => this.widths.clear());
  }

  setFontFamily(fontFamily: string) {
    if (this.family === fontFamily) return;
    this.family = fontFamily;
    this.curFont = "";
    this.widths.clear();
  }

  size(w: number, h: number, dpr: number, still = false) {
    this.w = w;
    this.h = h;
    roomy(this.canvas, w, h, dpr, still);
    this.c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.curFont = this.curAlign = this.curFill = this.curStroke = "";
    this.curHalo = false;
  }

  begin() {
    this.c.clearRect(0, 0, this.w, this.h);
    this.c.textBaseline = "alphabetic";
  }

  clear(x: number, y: number, w: number, h: number) {
    this.c.clearRect(x, y, w, h);
  }

  private setFont(size: number, weight: number): string {
    const f = `${weight} ${size}px ${this.family}`;
    if (this.curFont !== f) {
      this.curFont = f;
      this.c.font = f;
    }
    return f;
  }

  width(text: string, size = 12, weight = 500) {
    const key = `${weight}:${size}:${text}`;
    const hit = this.widths.get(key);
    if (hit !== undefined) return hit;
    this.setFont(size, weight);
    const wide = this.c.measureText(text).width;
    if (this.widths.size >= MAX_WIDTHS) this.widths.clear();
    this.widths.set(key, wide);
    return wide;
  }

  put(text: string, x: number, y: number, s: Say) {
    const a = s.a ?? 1;
    if (a <= 0.01 || !text || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.setFont(s.size ?? 12, s.weight ?? 500);
    const align = s.align ?? "left";
    if (this.curAlign !== align) {
      this.curAlign = align;
      this.c.textAlign = align;
    }
    if (s.clear) {
      const stroke = css(s.clear, a);
      if (this.curStroke !== stroke) {
        this.curStroke = stroke;
        this.c.strokeStyle = stroke;
      }
      if (!this.curHalo) {
        this.curHalo = true;
        this.c.lineWidth = 5;
        this.c.lineJoin = "round";
      }
      this.c.strokeText(text, x, y);
    }
    const fill = css(s.tint, a);
    if (this.curFill !== fill) {
      this.curFill = fill;
      this.c.fillStyle = fill;
    }
    this.c.fillText(text, x, y);
  }
}

const css = (c: Rgb, a: number) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
