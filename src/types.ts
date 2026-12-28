import type { Palette } from "./theme.ts";
import type { Kind } from "./drawings/kinds.ts";

/** One OHLCV candle bar (`t` is bar open timestamp in Unix milliseconds). */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type Look = "candles" | "bars" | "line";

/** Monte Carlo simulated path matrix emitted from an origin `(originTime, originPrice)`. */
export interface FanInput {
  /** Timestamp (Unix ms) where simulated paths anchor. */
  originTime: number;
  /** Price where simulated paths anchor (must be positive). */
  originPrice: number;
  /** Duration of one simulation step in milliseconds (e.g. 5 * 60_000 for 5-minute steps). */
  stepMs: number;
  /** Number of forward steps per path. */
  steps: number;
  /**
   * Row-major path moves in percent from `originPrice`: length `numPaths * steps`,
   * where path `p` at step `k` (`0 <= k < steps`) is `paths[p * steps + k]`.
   */
  paths: Float32Array;
  /** Optional human label rendered in the top-left of the forward simulation zone. */
  label?: string;
}

export interface DepthLevel {
  px: number;
  size: number;
}

export interface DepthBook {
  bids: DepthLevel[];
  asks: DepthLevel[];
}

export interface IndicatorConfig {
  ema?: number | false;
  sma?: number | false;
  bollinger?: { period: number; mult: number } | false;
  vwap?: boolean;
  supertrend?: { period: number; mult: number } | false;
  volumeProfile?: boolean;
  rsi?: number | false;
}

export interface FanDisplayOptions {
  bands?: boolean;
  paths?: "normal" | "vivid" | "off";
  ruler?: boolean;
  density?: boolean;
}

export interface ChartTelemetry {
  backend: "webgl2" | "2d";
  fps: number;
  frameMs: number;
  fboBakes: number;
  fboBlits: number;
  heldFbos: number;
  bars: number;
  paths: number;
}

export interface ChartOptions {
  /** Initial symbol title displayed in the top-left legend. */
  symbol?: string;
  /** Visual palette (`DARK_THEME` or `LIGHT_THEME`, or custom `Palette`). */
  theme?: Palette;
  /** Renderer backend selection (`"auto"` tries WebGL2 first, falls back to Canvas2D). */
  mode?: "auto" | "webgl2" | "2d";
  /** IANA timezone for X-axis labels (default `"UTC"`). */
  timeZone?: string;
  /** Price axis scale mode (default `false` = linear). */
  logScale?: boolean;
  /** Initial bar rendering style (default `"candles"`). */
  look?: Look;
  /** Show volume histogram on chart floor (default `true`). */
  volume?: boolean;
  /** Overlay and lower-pane indicators. */
  indicators?: IndicatorConfig;
  /** Monte Carlo fan display options. */
  fan?: FanDisplayOptions;
  /** Storage key prefix for persisted drawings (default `"glchart.drawings."`). */
  storagePrefix?: string;
  /** Active interactive drawing tool (`null` = pan/zoom). */
  tool?: Kind | null;
  /** Optional telemetry callback invoked after frames render. */
  onTelemetry?: (stats: ChartTelemetry) => void;
}
