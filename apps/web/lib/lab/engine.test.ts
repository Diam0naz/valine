import { test } from "node:test";
import assert from "node:assert/strict";
import { BUY_AND_HOLD, lookaheadCheck, run, tradeStats, type Bar, type Rule } from "./engine.ts";
import { THREE_AVERAGES, WEAK_CLOSE, ibs, threeAverageSteps } from "./rules.ts";

const DAY = 86_400;
/** Daily bars from a list of closes: open at the previous close, high/low a little around. */
function barsOf(closes: number[], t0 = 1_600_000_000): Bar[] {
  return closes.map((c, i) => {
    const o = i ? closes[i - 1]! : c;
    return { time: t0 + i * DAY, open: o, high: Math.max(o, c) * 1.01, low: Math.min(o, c) * 0.99, close: c };
  });
}
const NO_COSTS = { feeBps: 0, spreadBps: 0 };

test("buy and hold tracks the price; costs are paid on each change", () => {
  const bars = barsOf([100, 100, 110, 121]);
  const r = run(bars, BUY_AND_HOLD, { costs: NO_COSTS });
  // decided at the first close, filled at the second open (100), held to 121
  assert.ok(Math.abs(r.metrics.endValue - 12_100) < 1e-6);
  assert.equal(r.metrics.trades, 1);
  const c = run(bars, BUY_AND_HOLD, { costs: { feeBps: 10, spreadBps: 10 } });
  assert.ok(Math.abs(c.metrics.costsPaid - 19.96) < 0.01, "0.2% of what $10,000 buys after the cost");
  assert.ok(c.equity.every((e) => e.value <= 12_100), "no leverage: the cost comes out of the cash");
});

test("max drawdown, CAGR and Calmar", () => {
  const bars = barsOf([100, 100, 120, 90, 108]);
  const r = run(bars, BUY_AND_HOLD, { costs: NO_COSTS });
  assert.ok(Math.abs(r.metrics.maxDrawdown - 0.25) < 1e-9, "120 -> 90 is a 25% fall");
  assert.ok(r.metrics.cagr > 0 && r.metrics.calmar! > 0);
});

test("orders fill at the next open, never at the deciding close", () => {
  // the rule buys when it sees the jump; it must pay the next open, not the jump's close
  const jump: Rule = { id: "j", name: "j", warmup: 1, target: (b) => (b[b.length - 1]!.close > 150 ? 1 : 0) };
  const bars = barsOf([100, 200, 200]).map((b, i) => (i === 2 ? { ...b, open: 210, close: 200 } : b));
  const r = run(bars, jump, { costs: NO_COSTS });
  assert.ok(r.metrics.endValue < 10_000, "bought at 210, worth 200");
});

test("the from date: earlier bars are history only, a fresh account starts at from", () => {
  const closes = Array.from({ length: 300 }, (_, i) => 100 + i);
  const bars = barsOf(closes);
  const from = bars[250]!.time;
  const r = run(bars, THREE_AVERAGES, { costs: NO_COSTS, from });
  assert.equal(r.equity[0]!.time, from);
  assert.equal(r.metrics.startValue, 10_000);
  assert.equal(r.metrics.exposure > 0.9, true, "warm-up from history: invested from the first day");
});

test("three averages: a third per average the close is above", () => {
  const up = barsOf(Array.from({ length: 220 }, (_, i) => 100 + i));
  assert.equal(threeAverageSteps(up), 3);
  const fall = barsOf([...Array.from({ length: 220 }, (_, i) => 100 + i), 250]);
  assert.equal(threeAverageSteps(fall), 2, "250 is below the 50-day (~294), above the 150 and 200");
  const crash = barsOf([...Array.from({ length: 220 }, (_, i) => 100 + i), 230]);
  // averages: 50d ~ 294, 150d ~ 244, 200d ~ 219 (roughly) -> 230 is above only the 200d one
  assert.equal(threeAverageSteps(crash), 1);
});

test("weak close: buys a close at the bottom of the range, out within two days", () => {
  assert.equal(ibs({ time: 0, open: 10, high: 10, low: 0, close: 1 }), 0.1);
  const st: Record<string, number> = {};
  const base = barsOf(Array.from({ length: 25 }, () => 100));
  const weak = [...base, { time: base.at(-1)!.time + DAY, open: 100, high: 101, low: 95, close: 95.5 }];
  assert.equal(WEAK_CLOSE.target(weak, st), 1);
  const flat = [...weak, { time: weak.at(-1)!.time + DAY, open: 95.5, high: 96, low: 95, close: 95.2 }];
  assert.equal(WEAK_CLOSE.target(flat, st), 1, "day one: still weak, holds");
  const flat2 = [...flat, { time: flat.at(-1)!.time + DAY, open: 95.2, high: 96, low: 95, close: 95.1 }];
  assert.equal(WEAK_CLOSE.target(flat2, st), 0, "two days: out");
});

test("look-ahead check passes honest rules and catches a peeking one", () => {
  const bars = barsOf(Array.from({ length: 400 }, (_, i) => 100 + 20 * Math.sin(i / 9)));
  assert.deepEqual(lookaheadCheck(bars, THREE_AVERAGES), { ok: true });
  assert.deepEqual(lookaheadCheck(bars, WEAK_CLOSE), { ok: true });
  let calls = 0;
  const leaky: Rule = { id: "l", name: "l", warmup: 1, target: () => (calls++ < 400 ? 1 : 0) };
  assert.equal(lookaheadCheck(bars, leaky).ok, false, "decisions that depend on more than past bars are caught");
});

test("safety switch: stays out while the paper record of the last trips is a loss", () => {
  // a rule that buys every other day into a falling market: every paper trip loses
  const falling = barsOf(Array.from({ length: 60 }, (_, i) => 100 - i * 0.5));
  const flip: Rule = { id: "f", name: "f", warmup: 1, target: (b) => (b.length % 2 ? 1 : 0) };
  const plain = run(falling, flip, { costs: NO_COSTS });
  const guarded = run(falling, flip, { costs: NO_COSTS, safetySwitch: { lookback: 3 } });
  assert.ok(guarded.metrics.endValue > plain.metrics.endValue, "the switch cut the losing trades");
  assert.ok(guarded.switchedOffDays > 0);
  assert.ok(guarded.metrics.trades < plain.metrics.trades);
});

test("trade stats: a rule that wins 1 time in 10 but wins big still shows a profit per trade", () => {
  const trips = [{ ret: 0.9 }, ...Array.from({ length: 9 }, () => ({ ret: -0.08 }))];
  const s = tradeStats(trips);
  assert.equal(s.roundTrips, 10);
  assert.ok(Math.abs(s.avgTrade! - 0.018) < 1e-9, "(0.9 - 0.72) / 10");
  assert.ok(Math.abs(s.payoff! - 11.25) < 1e-9);
  assert.ok(Math.abs(s.breakEvenWinRate! - 1 / 12.25) < 1e-9, "needs only about 8% wins");
});

test("trade stats: no losses or no wins leave the payoff unknown, never infinite", () => {
  assert.equal(tradeStats([{ ret: 0.1 }]).payoff, null);
  assert.equal(tradeStats([{ ret: -0.1 }]).payoff, null);
  assert.equal(tradeStats([]).avgTrade, null);
});
