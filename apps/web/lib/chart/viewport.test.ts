import { test } from "node:test";
import assert from "node:assert/strict";
import { VIEW, clampRange, panRange, wheelPixels, zoomRange } from "./viewport.ts";

const BARS = 500; // bars 0..499

test("never scrolls left of the oldest bar", () => {
  const r = clampRange({ from: -200, to: -100 }, BARS);
  assert.equal(r.from, VIEW.minFrom);
  assert.equal(r.to - r.from, 100, "keeps the width");
  const p = panRange({ from: 0, to: 100 }, -5000, 8, BARS);
  assert.equal(p.from, VIEW.minFrom);
});

test("allows some room right of the latest bar for drawing, but not unlimited", () => {
  const r = clampRange({ from: 450, to: 550 }, BARS); // 51 bars past the last
  assert.ok(r.to > 499, "some empty space stays");
  assert.ok(r.to - 499 <= Math.max(VIEW.minRightBars, 100 * VIEW.rightRoom) + 1e-9);
  assert.equal(r.to - r.from, 100);
  const far = panRange({ from: 400, to: 500 }, 100_000, 8, BARS);
  assert.ok(far.to - 499 <= 30 + 1e-9, "a long swipe stops at the room");
});

test("zooming out past everything shows every bar plus the room, with no blank on the left", () => {
  let r = { from: 0, to: 400 };
  for (let i = 0; i < 200; i++) r = zoomRange(r, 450, 300, BARS);
  assert.equal(r.from, VIEW.minFrom);
  assert.ok(r.to > 499 && r.to < 499 + 0.31 * (r.to - r.from) + 1);
});

test("zoom never goes tighter than the minimum number of bars", () => {
  let r = { from: 100, to: 200 };
  for (let i = 0; i < 300; i++) r = zoomRange(r, 150, -300, BARS);
  assert.ok(Math.abs(r.to - r.from - VIEW.minBars) < 1e-6);
});

test("one wheel notch zooms 5%, half the library's 10%, and a big flick is capped", () => {
  const r = zoomRange({ from: 100, to: 300 }, 200, 100, BARS);
  assert.ok(Math.abs(r.to - r.from - 210) < 1e-6);
  const flick = zoomRange({ from: 100, to: 300 }, 200, 5000, BARS);
  assert.ok(Math.abs(flick.to - flick.from - 200 * (1 + VIEW.maxZoomStep)) < 1e-6);
});

test("zoom stays anchored on the bar under the pointer", () => {
  const r = zoomRange({ from: 100, to: 300 }, 150, -100, BARS);
  // the anchor keeps its share of the view: a quarter from the left
  assert.ok(Math.abs((150 - r.from) / (r.to - r.from) - 0.25) < 1e-9);
});

test("panning is slower than the library: 100 px of wheel moves the view 35 px of bars", () => {
  const r = panRange({ from: 100, to: 200 }, 100, 10, BARS);
  assert.ok(Math.abs(r.from - 103.5) < 1e-9);
});

test("wheel deltas in lines or pages become pixels", () => {
  assert.deepEqual(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }), { dx: 0, dy: 48 });
  assert.deepEqual(wheelPixels({ deltaX: 2, deltaY: 0, deltaMode: 0 }), { dx: 2, dy: 0 });
});

test("short histories still work: fewer bars than the minimum view", () => {
  const r = clampRange({ from: -50, to: 50 }, 5);
  assert.equal(r.from, VIEW.minFrom);
  assert.ok(r.to - r.from >= VIEW.minBars);
});
