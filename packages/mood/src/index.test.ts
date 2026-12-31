import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, moodMismatch, moodOf, moodText, yearBarsFor } from "./index.ts";

/** Deterministic noise in [-1, 1]. */
function noise(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return (x / 2147483648) * 2 - 1;
  };
}

/** `n` closes: drift per bar plus noise of size `amp` (fractions). */
function series(n: number, drift: number, amp: number, seed = 7, start = 100): number[] {
  const r = noise(seed);
  const out = [start];
  for (let i = 1; i < n; i++) out.push(out[i - 1]! * (1 + drift + amp * r()));
  return out;
}

test("too little history gives no label", () => {
  assert.equal(moodOf(series(50, 0, 0.01)), null);
});

test("a quiet range reads sideways", () => {
  // a year of mixed history, then a long calm stretch
  const closes = [...series(200, 0, 0.03, 3), ...series(150, 0, 0.003, 5, 100)];
  assert.equal(moodOf(closes)?.mood, "sideways");
});

test("a clean climb reads trending up", () => {
  const closes = [...series(250, 0, 0.02, 11), ...series(60, 0.01, 0.002, 13, 100)];
  const m = moodOf(closes)!;
  assert.equal(m.mood, "trending");
  assert.equal(m.direction, "up");
  assert.equal(moodText(m), "Trending up");
});

test("big swings without direction read choppy", () => {
  const calm = series(250, 0, 0.005, 17);
  const r = noise(19);
  const swings = [calm[calm.length - 1]!];
  for (let i = 1; i < 60; i++) swings.push(100 * (1 + 0.06 * (i % 2 ? 1 : -1) + 0.01 * r()));
  assert.equal(moodOf([...calm, ...swings])?.mood, "choppy");
});

test("a sharp fall on high volatility reads crash", () => {
  const calm = series(300, 0.0005, 0.01, 23);
  const r = noise(29);
  const fall = [calm[calm.length - 1]!];
  for (let i = 1; i < 20; i++) fall.push(fall[i - 1]! * (1 - 0.04 + 0.03 * r()));
  assert.equal(moodOf([...calm, ...fall])?.mood, "crash");
});

test("one odd bar doesn't flip the label; two in a row do", () => {
  // classify itself is the rule table
  assert.equal(classify(0.9, 0.5, 0.5, 0.1), "trending");
  assert.equal(classify(0.1, 0.9, 0.5, 0.0), "choppy");
  assert.equal(classify(0.1, 0.9, 0.02, -0.2), "crash");
  assert.equal(classify(0.1, 0.1, 0.5, 0.0), "sideways");
  const closes = [...series(250, 0, 0.02, 11), ...series(60, 0.01, 0.002, 13, 100)];
  const m = moodOf(closes)!;
  assert.ok(m.since <= closes.length - 2, "the label took hold at least two bars ago");
});

test("mismatch notes: buys against the mood are flagged, exits never", () => {
  assert.match(moodMismatch({ mood: "crash", direction: "down" }, { side: "buy" })!, /falling price/);
  assert.match(moodMismatch({ mood: "trending", direction: "down" }, { side: "buy" })!, /against the trend/);
  assert.equal(moodMismatch({ mood: "trending", direction: "up" }, { side: "buy" }), null);
  assert.match(moodMismatch({ mood: "sideways", direction: "flat" }, { side: "buy", style: "trend" })!, /trend rule in a sideways market/);
  assert.match(moodMismatch({ mood: "trending", direction: "up" }, { side: "buy", style: "reversion" })!, /buy-the-dip/);
  assert.equal(moodMismatch({ mood: "crash", direction: "down" }, { side: "sell", exit: true }), null);
  assert.equal(moodMismatch({ mood: "sideways", direction: "flat" }, { side: "buy" }), null);
});

test("bars in a year by timeframe", () => {
  assert.equal(yearBarsFor("1d"), 365);
  assert.equal(yearBarsFor("1h"), 8760);
  assert.equal(yearBarsFor("4h"), 2190);
  assert.equal(yearBarsFor("1w"), 52);
});
