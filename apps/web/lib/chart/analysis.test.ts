import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeCandles, computeStudy, findLevels, parseStudy, roundPrice } from "./analysis.ts";
import type { Candle } from "./types";

/** Price oscillating between ~90 and ~110 with a slow drift, one bar per hour. */
function wave(n: number, drift = 0): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const mid = 100 + 10 * Math.sin(i / 6) + drift * i;
    out.push({ time: 1_700_000_000 + i * 3600, open: mid - 0.5, high: mid + 1, low: mid - 1, close: mid + 0.5, volume: 100 });
  }
  return out;
}

test("findLevels clusters repeated swing highs and lows", () => {
  const levels = findLevels(wave(200), 3, 1.5);
  const top = levels.filter((l) => l.price > 105);
  const bottom = levels.filter((l) => l.price < 95);
  assert.ok(top.length >= 1 && bottom.length >= 1);
  assert.ok(top.some((l) => l.touches >= 3), "the wave tops repeat, so they should cluster");
  assert.ok(bottom.some((l) => l.touches >= 3));
});

test("analyzeCandles reads an uptrend and places supports below, resistances above", () => {
  const a = analyzeCandles(wave(300, 0.5));
  assert.equal(a.trend, "up");
  assert.ok(a.supports.every((l) => l.price < a.last));
  assert.ok(a.resistances.every((l) => l.price > a.last));
  assert.ok(a.rsi14 !== null && a.rsi14 >= 0 && a.rsi14 <= 100);
  assert.ok(a.ema200 !== null);
  assert.ok(a.atrPct !== null && a.atrPct > 0);
});

test("analyzeCandles reads a downtrend", () => {
  assert.equal(analyzeCandles(wave(300, -0.5)).trend, "down");
});

test("analyzeCandles refuses too little data", () => {
  assert.throws(() => analyzeCandles(wave(10)), /at least 30/);
});

test("parseStudy accepts known types, clamps periods, rejects junk", () => {
  assert.deepEqual(parseStudy({ type: "ema", period: 50 }), { type: "ema", period: 50 });
  assert.deepEqual(parseStudy({ type: "rsi" }), { type: "rsi", period: 14 });
  assert.deepEqual(parseStudy({ type: "ema", period: 9999 }), { type: "ema", period: 20 });
  assert.deepEqual(parseStudy({ type: "macd" }), { type: "macd" });
  assert.equal(parseStudy({ type: "ichimoku" }), null);
  assert.equal(parseStudy("ema"), null);
});

test("computeStudy returns the expected lines", () => {
  const c = wave(120);
  assert.equal(computeStudy({ type: "bollinger", period: 20 }, c).lines.length, 3);
  const r = computeStudy({ type: "rsi", period: 14 }, c);
  assert.deepEqual(r.refs, [30, 70]);
  assert.ok(r.lines[0]!.points.length > 90);
  assert.equal(computeStudy({ type: "macd" }, c).lines[0]!.style, "histogram");
});

test("roundPrice keeps sensible precision", () => {
  assert.equal(roundPrice(54.123456), 54.123);
  assert.equal(roundPrice(0.000123456), 0.00012346);
  assert.equal(roundPrice(96543.21), 96543);
});
