# glchart

A zero-dependency TypeScript + WebGL2 charting and GPU Monte Carlo fan engine extracted from [Cohorra Desk](https://app.cohorra.com), with a built-in Canvas2D fallback, 11 pure technical indicators, an interactive annotation engine, and a standalone browser demo.

**[Live interactive WebGL2 demo -> zainalzh.github.io/glchart](https://zainalzh.github.io/glchart/)** · [github.com/ZainAlzh](https://github.com/ZainAlzh)

![glchart WebGL2 interactive demo showing pixel-aligned candles, Bollinger bands, Volume Profile, RSI, and a 1,024-path GPU Monte Carlo fan with hover-highlighted crossing paths](docs/preview.png)

## Why I built this

Standard browser charting libraries draw candles well, but they stall the moment you try to render a live probabilistic simulation alongside the tape: 1,000+ forward Monte Carlo paths updating at 60 fps, smooth quantile fan morphing, hover-highlighted path subsets, terminal kernel density silhouettes, and crisp pixel-aligned wicks during pinch-zoom springs.

`glchart` keeps the rendering pipeline tiny and explicit. Every frame batches three WebGL2 (`#version 300 es`) primitives onto one GPU canvas while text renders on a stacked 2D canvas so browser typography stays sharp:

- **`BOX` (instanced SDF):** One instanced signed-distance-field shader draws pixel-snapped candles, wicks, gridlines, dots, rings, volume bars, depth histograms, and rotated rounded-cap strokes with analytical `dpr` anti-aliasing.
- **`BAND` (`TRIANGLE_STRIP`):** Translucent quantile bands and Bollinger envelopes.
- **`THREAD` (procedural `gl_VertexID` + FBO cache):** Uploads `numPaths x steps` float32 moves as an `R32F` texture and draws 1,024+ simulated paths with zero vertex buffers, subdividing step 0 along `sqrt(t)` (`OPENS = 16`) with slope-compensated opacity so converging paths do not flare at the origin.
- **Zero-rebake hover lighting & spring stretch:** Base paths render into a padded offscreen `RGBA8` FBO cached by LRU (`MOST = 12`). During pan/zoom springs the cached FBO stretches smoothly and re-bakes once on settle. Hovering a future price packs up to 1,024 crossing path IDs per batch into `uniform uvec4 litIds[128]` and overlays them directly without invalidating the cached FBO.
- **Automatic Canvas2D fallback & context-loss recovery:** If WebGL2 is unavailable (or `mode: "2d"` is selected), `Plain` implements the exact same `Paint` interface on Canvas2D. On GPU resets (`webglcontextlost` / `webglcontextrestored`), shaders, buffers, and textures rebuild automatically.

## Package overview

- `src/gl.ts`: WebGL2 `Painter`, Canvas2D `Plain` fallback, `roomy()` 256px-quantized resize helper (prevents blank Safari flashes during layout drags), `rgb()` / `mix()` color utilities.
- `src/words.ts`: Crisp 2D canvas text overlay with width caching and background halos.
- `src/fan/paths.ts`: `MonteCarloField` computing P10/P25/P75/P90 quantile bands, smooth simulation morphing, first-passage touch probabilities (`touchChance`), hover crossing path subsets (`lightCrossing`), and Gaussian terminal KDE density (`terminalDensity`).
- `src/indicators/studies.ts`: 11 pure zero-dependency technical indicators (`sma`, `ema`, `rsi`, `macd`, `atr`, `bollinger`, `donchian`, `stochastic`, `supertrend`, `vwap`, and `profile` with POC + 70% value area) plus a `dayStart` UTC session-boundary helper.
- `src/drawings/`: Framework-agnostic annotation engine (12 tools: `trend`, `ray`, `level`, `moment`, `zone`, `channel`, `fib`, `measure`, `long`, `short`, `note`, `gate`) with linear and log-scale hit-testing, OHLC magnet snapping, undo/redo, and cross-tab storage sync.
- `src/chart.ts`: High-level imperative `createChart(container, options)` controller wiring candles/bars/line, indicators, RSI sub-pane, GPU Monte Carlo fan, probability ruler, KDE silhouette, drawings, pan/zoom/pinch gestures, telemetry, and `exportPNG()`.
- `demo/`: Interactive Vite playground running synthetic jump-diffusion OHLCV + 1,024-path Monte Carlo regimes with live FPS, frame-time, and FBO bake telemetry.

## Quickstart

Install dev dependencies (TypeScript and Vite; runtime dependencies are zero) and launch the interactive demo:

```sh
npm install
npm run dev
```

Run typechecking, tests, library build, and static demo build:

```sh
npm run typecheck
npm test
npm run build
npm run build:demo
```

Mount `@cohorra/glchart` in any browser app (vanilla TS/JS, React, Vue, Svelte, or Solid):

```sh
npm install @cohorra/glchart
```

```ts
import { createChart, DARK_THEME } from "@cohorra/glchart";

const chart = createChart(document.getElementById("chart")!, {
  symbol: "BTC-PERP",
  theme: DARK_THEME,
  indicators: { ema: 20, bollinger: { period: 20, mult: 2 }, volumeProfile: true, rsi: 14 },
  fan: { bands: true, paths: "normal", ruler: true, density: true },
});

chart.setBars(bars, true);
chart.setFan({
  originTime: lastBar.t + 300_000,
  originPrice: lastBar.c,
  stepMs: 300_000,
  steps: 24,
  paths: float32MovePctMatrix, // length = numPaths * steps
});
```

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
