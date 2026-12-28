import assert from "node:assert/strict";
import { test } from "node:test";
import { MonteCarloField } from "../src/fan/paths.ts";
import { OPENS } from "../src/gl.ts";
import { apart, fine, Scale, ticks, times } from "../src/scale.ts";
import { even, parted, shaped } from "../src/shape.ts";
import type { FanInput } from "../src/types.ts";

test("Scale round-trips linear and log coordinates safely even for non-positive inputs", () => {
  const lin = new Scale({ x: 0, y: 20, w: 800, h: 400 }, 500, 1000, 10, 90, 110, false);
  assert.ok(Math.abs(lin.px(lin.y(103.5)) - 103.5) < 1e-9);
  assert.ok(Math.abs(lin.t(lin.x(1250)) - 1250) < 1e-9);

  const log = new Scale({ x: 0, y: 20, w: 800, h: 400 }, 500, 1000, 10, -5, 110, true);
  assert.ok(Number.isFinite(log.y(100)));
  assert.ok(Math.abs(log.px(log.y(42)) - 42) < 1e-6);

  const tks = ticks(99.1, 101.4, 5);
  assert.ok(tks.length >= 3 && fine(tks) <= 2);
  const ts = times(Date.UTC(2026, 0, 1, 0, 0), Date.UTC(2026, 0, 1, 6, 0), 60_000, 60, "UTC");
  assert.ok(ts.at.length >= 3);
  const placed = apart([100, 101, 102], 14, 0, 400);
  assert.ok(placed[1]! - placed[0]! >= 13.9 && placed[2]! - placed[1]! >= 13.9);
});

test("multi-pane grid splits and seam dragging respect minimum pane width", () => {
  const sp = even(4);
  const { boxes, seams } = shaped(4, sp, 1000, 600);
  assert.equal(boxes.length, 4);
  assert.equal(seams.length, 2);
  assert.equal(parted([0.5], 0, 0.99, 0.2)[0], 0.8);
});

test("MonteCarloField computes ordered quantile bands, touch probabilities, hover subsets, morphing, and KDE density", () => {
  const steps = 12;
  const numPaths = 200;
  const paths = new Float32Array(numPaths * steps);
  for (let p = 0; p < numPaths; p++) {
    const slope = ((p / (numPaths - 1)) * 2 - 1) * 0.5; // -0.5% to +0.5% per step
    for (let k = 0; k < steps; k++) paths[p * steps + k] = slope * (k + 1);
  }
  const fan: FanInput = {
    originTime: 1_700_000_000_000,
    originPrice: 100,
    stepMs: 300_000,
    steps,
    paths,
  };
  const field = new MonteCarloField();
  assert.equal(field.set(fan), true);
  field.rest();
  assert.equal(field.numPaths, numPaths);
  assert.equal(field.knotSteps.length, OPENS + steps);

  // Quantiles are strictly ordered P10 < P25 < P75 < P90 at terminal step
  const lastK = field.knotSteps.length - 1;
  const [p10, p25, p75, p90] = [0, 1, 2, 3].map((i) => field.at(i, lastK)) as [number, number, number, number];
  assert.ok(p10 < p25 && p25 < p75 && p75 < p90, `${p10}, ${p25}, ${p75}, ${p90}`);

  // Touch probability at +3% should be roughly 25% of uniform [-6%, +6%] paths
  const up = field.touchChance(3.0, steps);
  assert.ok(up.share > 0.2 && up.share < 0.3, `share=${up.share}`);
  assert.ok(up.ids.length > 40 && up.medianStep !== null);

  // Hover lighting populates litIds without bumping GPU thread marks
  const markedBefore = field.threads!.marked;
  field.lightCrossing(3.0, steps);
  assert.equal(field.threads!.marked, markedBefore);
  assert.equal(field.litIds?.length, up.ids.length);

  // Morphing to a second fan captures `was` snapshot and advances `turn`
  const paths2 = paths.map((v) => v * 2);
  field.set({ ...fan, paths: paths2 });
  assert.ok(field.threads!.was !== null && field.threads!.turn === 1);

  // Terminal KDE density is normalized in [0, 1] with peak 1
  const kde = field.terminalDensity(32);
  assert.equal(kde.length, 32);
  assert.ok(Math.max(...kde.map((b) => b.weight)) === 1);
});
