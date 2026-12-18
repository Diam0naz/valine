import { test } from "node:test";
import assert from "node:assert/strict";
import { HORIZON_BARS, MIN_RESULTS, RECORD_COST_BPS, openPaper, recordLine, settle, trackRecords, type PaperSignal } from "./record.ts";
import type { Signal } from "./signals.ts";

const sig = (direction: "up" | "down" | undefined, price = 100): Signal => ({
  key: `k${Math.random()}`,
  kind: "breakout",
  severity: "notice",
  symbol: "SOL",
  timeframe: "1h",
  bar: 1_700_000_000,
  price,
  direction,
  text: "",
});

test("only signals with a direction get a paper record", () => {
  assert.equal(openPaper(sig(undefined), { source: "binance" }), null);
  const p = openPaper(sig("up"), { source: "onchain", mint: "M" })!;
  assert.equal(p.group, "breakout:up");
  assert.equal(p.due, 1_700_000_000 + 3600 * (HORIZON_BARS + 1));
  assert.equal(p.mint, "M");
});

test("settles at the horizon bar, signed by direction, after costs", () => {
  const up = openPaper(sig("up"), { source: "binance" })!;
  const down = openPaper(sig("down"), { source: "binance" })!;
  const candles = [{ time: up.bar + 3600 * 5, close: 101 }, { time: up.bar + 3600 * HORIZON_BARS, close: 102 }];
  assert.equal(settle(up, candles), 200 - RECORD_COST_BPS);
  assert.equal(settle(down, candles), -200 - RECORD_COST_BPS);
  assert.equal(settle(up, candles.slice(0, 1)), null, "not due yet");
});

test("the switch pauses a kind of signal whose recent paper results sum to a loss", () => {
  const mk = (group: string, result: number): PaperSignal => ({ id: `${Math.random()}`, group, symbol: "SOL", timeframe: "1h", source: "binance", bar: 0, price: 1, due: 0, result });
  const losing = Array.from({ length: MIN_RESULTS }, (_, i) => mk("rsi:up", i % 3 ? -40 : 50));
  const winning = Array.from({ length: MIN_RESULTS }, () => mk("breakout:up", 25));
  const young = [mk("cross:down", -100)];
  const t = trackRecords([...losing, ...winning, ...young]);
  assert.equal(t["rsi:up"]!.paused, true);
  assert.equal(t["breakout:up"]!.paused, false);
  assert.equal(t["cross:down"]!.paused, false, "too few results to judge");
  assert.match(recordLine(t["rsi:up"]), /^paused/);
  assert.match(recordLine(t["breakout:up"]), /worked 10\/10/);
  // it comes back on when recent results recover
  const recovered = trackRecords([...losing, ...Array.from({ length: 20 }, () => mk("rsi:up", 30))]);
  assert.equal(recovered["rsi:up"]!.paused, false);
});
