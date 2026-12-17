import { test } from "node:test";
import assert from "node:assert/strict";
import { describePlan, matches, parsePlan, type Plan } from "./plans.ts";
import type { Signal } from "./signals.ts";

const sig = (over: Partial<Signal> = {}): Signal => ({
  key: "k",
  kind: "cross",
  severity: "alert",
  symbol: "SOL",
  timeframe: "1h",
  bar: 1,
  price: 180,
  direction: "up",
  text: "crossed",
  drawingId: "d1",
  ...over,
});

const plan = (raw: Record<string, unknown>): Plan => {
  const p = parsePlan(raw, "agent", 1_800_000_000_000);
  assert.ok(!("error" in p), JSON.stringify(p));
  return p as Plan;
};

test("a drawing plan fires on a cross of that drawing in its direction only", () => {
  const p = plan({ symbol: "sol", drawingId: "d1", direction: "up" });
  assert.equal(p.symbol, "SOL");
  assert.ok(matches(p, sig()));
  assert.ok(!matches(p, sig({ direction: "down" })));
  assert.ok(!matches(p, sig({ drawingId: "d2" })));
  assert.ok(!matches(p, sig({ symbol: "JUP" })));
  assert.ok(matches(p, sig({ kind: "zone" })));
  assert.ok(!matches(p, sig({ kind: "volume" })));
  assert.ok(!matches({ ...p, firedAt: 1 }, sig()), "a fired plan stays fired");
});

test("a signal plan fires on its kind, any direction unless given", () => {
  const p = plan({ symbol: "JUP", signal: "breakout" });
  assert.ok(matches(p, sig({ symbol: "JUP", kind: "breakout", direction: "down", drawingId: undefined })));
  assert.ok(!matches(p, sig({ symbol: "JUP", kind: "rsi" })));
});

test("parsePlan refuses bad input with a reason the model can read", () => {
  assert.ok("error" in parsePlan({ symbol: "SOL" }, "agent"));
  assert.ok("error" in parsePlan({ symbol: "SOL", signal: "moon" }, "agent"));
  assert.ok("error" in parsePlan({ symbol: "SOL", signal: "rsi", order: { side: "buy" } }, "agent"));
  assert.ok("error" in parsePlan({ symbol: "not a symbol!", signal: "rsi" }, "agent"));
});

test("orders are kept with exactly one size, and described", () => {
  const p = plan({ symbol: "SOL", drawingId: "d1", order: { side: "buy", amountUsd: 20, amountTokens: 3, thesis: "t", invalidation: "i" } });
  assert.deepEqual(p.order, { side: "buy", amountUsd: 20, thesis: "t", invalidation: "i", invalidationPrice: null });
  assert.equal(describePlan(p, () => "your trendline"), "When SOL crosses your trendline, then prepare a buy of $20");
});
