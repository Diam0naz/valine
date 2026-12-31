import { test } from "node:test";
import assert from "node:assert/strict";
import { BUY_AND_HOLD, run, type Bar, type Rule } from "./engine.ts";
import { MIN_WINDOWS, beats, pickSizes, walkForward, windowPlan } from "./walkforward.ts";

const DAY = 86_400;
const T0 = 1_600_000_000;
function barsOf(closes: number[]): Bar[] {
  return closes.map((c, i) => {
    const o = i ? closes[i - 1]! : c;
    return { time: T0 + i * DAY, open: o, high: Math.max(o, c) * 1.01, low: Math.min(o, c) * 0.99, close: c };
  });
}
const NO_COSTS = { feeBps: 0, spreadBps: 0 };
const OUT: Rule = { id: "out", name: "Always out", warmup: 1, target: () => 0 };
const IN: Rule = { id: "in", name: "Always in", warmup: 1, target: () => 1 };

test("windows: each test stretch follows its tuning stretch, never overlaps it, and rolls by one test stretch", () => {
  const bars = barsOf(Array.from({ length: 1000 }, (_, i) => 100 + i));
  const plan = windowPlan(bars, T0, { trainDays: 365, testDays: 91 });
  assert.ok(plan.length >= MIN_WINDOWS);
  for (const w of plan) {
    assert.equal(w.testFrom - w.trainFrom, 365 * DAY);
    assert.ok(w.testTo >= w.testFrom && w.testTo < w.testFrom + 91 * DAY);
  }
  for (let i = 1; i < plan.length; i++) assert.equal(plan[i]!.testFrom - plan[i - 1]!.testFrom, 91 * DAY, "test stretches are back to back");
  assert.ok(plan[plan.length - 1]!.testTo <= bars[bars.length - 1]!.time);
});

test("window sizes shrink to fit the history, and give up when even the smallest can't make 3 windows", () => {
  const long = barsOf(Array.from({ length: 1500 }, () => 100));
  assert.deepEqual(pickSizes(long, T0), { trainDays: 730, testDays: 182 });
  const mid = barsOf(Array.from({ length: 700 }, () => 100));
  assert.deepEqual(pickSizes(mid, T0), { trainDays: 365, testDays: 91 });
  assert.equal(pickSizes(barsOf(Array.from({ length: 250 }, () => 100)), T0), null);
});

test("tuning picks on the past only: the choice can't see the test stretch", () => {
  // rises for 400 days, then falls. Tuned on the rise, "always in" wins and is then tested on the fall.
  const closes = [...Array.from({ length: 400 }, (_, i) => 100 + i), ...Array.from({ length: 300 }, (_, i) => 499 - i)];
  const bars = barsOf(closes);
  const sizes = { trainDays: 365, testDays: 91 };
  const plan = windowPlan(bars, T0, sizes).slice(0, 1);
  const wf = walkForward(bars, [OUT, IN], BUY_AND_HOLD, plan, sizes, { costs: NO_COSTS });
  assert.equal(wf.windows[0]!.chosenName, "Always in", "chosen from the rising tuning years");
  // the test window covers days 365..455: mostly the fall, so it loses, and nothing hides that
  assert.ok(wf.windows[0]!.test.cagr < 0);
});

test("the test stretches chain into one account", () => {
  const bars = barsOf(Array.from({ length: 900 }, (_, i) => 100 * Math.pow(1.001, i)));
  const sizes = { trainDays: 365, testDays: 91 };
  const plan = windowPlan(bars, T0, sizes);
  const wf = walkForward(bars, [IN], BUY_AND_HOLD, plan, sizes, { costs: NO_COSTS });
  const product = wf.windows.reduce((v, w) => v * (w.test.endValue / w.test.startValue), 10_000);
  assert.ok(Math.abs(wf.metrics.endValue - product) < 1e-6);
  assert.equal(wf.windows[1]!.test.startValue, wf.windows[0]!.test.endValue);
  assert.equal(wf.madeMoney, plan.length);
});

test("costs are paid again in every window, so a churning rule pays for each re-entry", () => {
  const bars = barsOf(Array.from({ length: 900 }, () => 100));
  const sizes = { trainDays: 365, testDays: 91 };
  const plan = windowPlan(bars, T0, sizes);
  const wf = walkForward(bars, [IN], BUY_AND_HOLD, plan, sizes, { costs: { feeBps: 10, spreadBps: 10 } });
  assert.equal(wf.metrics.trades, plan.length, "one entry per window");
  assert.ok(wf.metrics.endValue < 10_000);
});

test("beats: losing less than holding is not beating it", () => {
  const bars = barsOf([100, 100, 90, 80]);
  const out = run(bars, OUT, { costs: NO_COSTS }).metrics;
  const hold = run(bars, BUY_AND_HOLD, { costs: NO_COSTS }).metrics;
  assert.equal(beats(out, hold), false);
});
