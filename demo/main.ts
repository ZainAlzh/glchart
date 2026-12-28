import { createChart, DARK_THEME, LIGHT_THEME, type Kind, type Look } from "../src/index.ts";
import { syntheticBars, syntheticDepth, syntheticFan } from "./synth.ts";

const container = document.getElementById("chart")!;
const hudBackend = document.getElementById("hud-backend")!;
const hudFps = document.getElementById("hud-fps")!;
const hudFrame = document.getElementById("hud-frame")!;
const hudFbo = document.getElementById("hud-fbo")!;
const hudPaths = document.getElementById("hud-paths")!;

const stepMs = 5 * 60_000;
const bars = syntheticBars(240, stepMs, 42);
let regime: "calm" | "stressed" = "calm";
let seedCounter = 101;
let isLight = false;
let isLog = false;
let isVivid = false;
let use2d = false;
const indState = {
  ema: 20 as number | false,
  bollinger: { period: 20, mult: 2 } as { period: number; mult: number } | false,
  vwap: false,
  volumeProfile: true,
  rsi: 14 as number | false,
};

const chart = createChart(container, {
  symbol: "SYNTH-PERP · 5m",
  theme: DARK_THEME,
  indicators: indState,
  fan: { bands: true, paths: "normal", ruler: true, density: true },
  onTelemetry(t) {
    hudBackend.textContent = `Backend: ${t.backend.toUpperCase()}`;
    hudFps.textContent = `FPS: ${t.fps}`;
    hudFrame.textContent = `Frame: ${t.frameMs.toFixed(2)} ms`;
    hudFbo.textContent = `FBO bakes: ${t.fboBakes} · blits: ${t.fboBlits}`;
    hudPaths.textContent = `Paths: ${t.paths.toLocaleString("en-US")}`;
  },
});

const last = bars.at(-1)!;
chart.setBars(bars, true);
chart.setDepth(syntheticDepth(last.c));
chart.setFan(syntheticFan(last, stepMs, 24, 1024, regime, seedCounter));

// Look buttons
document.querySelectorAll<HTMLButtonElement>("button[data-look]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("button[data-look]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    chart.setLook(btn.dataset.look as Look);
  });
});

// Log scale
const btnLog = document.getElementById("btn-log")!;
btnLog.addEventListener("click", () => {
  isLog = !isLog;
  btnLog.classList.toggle("active", isLog);
  chart.setLogScale(isLog);
});

// Theme toggle
const btnTheme = document.getElementById("btn-theme")!;
btnTheme.addEventListener("click", () => {
  isLight = !isLight;
  document.body.classList.toggle("light", isLight);
  btnTheme.textContent = isLight ? "Dark" : "Light";
  chart.setTheme(isLight ? LIGHT_THEME : DARK_THEME);
});

// Backend toggle
const btnBackend = document.getElementById("btn-backend")!;
btnBackend.addEventListener("click", () => {
  use2d = !use2d;
  btnBackend.classList.toggle("active", use2d);
  btnBackend.textContent = use2d ? "WebGL2" : "2D Fallback";
  chart.setMode(use2d ? "2d" : "webgl2");
});

// Indicators
const wireInd = (id: string, toggle: () => boolean) => {
  const btn = document.getElementById(id)!;
  btn.addEventListener("click", () => {
    btn.classList.toggle("active", toggle());
    chart.setIndicators(indState);
  });
};
wireInd("ind-ema", () => !!(indState.ema = indState.ema ? false : 20));
wireInd("ind-bb", () => !!(indState.bollinger = indState.bollinger ? false : { period: 20, mult: 2 }));
wireInd("ind-vwap", () => (indState.vwap = !indState.vwap));
wireInd("ind-vp", () => (indState.volumeProfile = !indState.volumeProfile));
wireInd("ind-rsi", () => !!(indState.rsi = indState.rsi ? false : 14));

// Regime morph
document.getElementById("btn-regime")!.addEventListener("click", () => {
  regime = regime === "calm" ? "stressed" : "calm";
  seedCounter += 17;
  const curLast = bars.at(-1)!;
  chart.setFan(syntheticFan(curLast, stepMs, 24, 1024, regime, seedCounter));
});

const btnVivid = document.getElementById("btn-vivid")!;
btnVivid.addEventListener("click", () => {
  isVivid = !isVivid;
  btnVivid.classList.toggle("active", isVivid);
  chart.setFanDisplay({ paths: isVivid ? "vivid" : "normal" });
});

document.getElementById("btn-ctx-loss")!.addEventListener("click", () => {
  chart.simulateContextLoss();
});

// Drawing tools
document.querySelectorAll<HTMLButtonElement>("button[data-tool]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const active = btn.classList.contains("active");
    document.querySelectorAll("button[data-tool]").forEach((b) => b.classList.remove("active"));
    if (active) {
      chart.setTool(null);
    } else {
      btn.classList.add("active");
      chart.setTool(btn.dataset.tool as Kind);
    }
  });
});

document.getElementById("btn-clear-draw")!.addEventListener("click", () => chart.clearDrawings());
document.getElementById("btn-reset")!.addEventListener("click", () => chart.resetView());
