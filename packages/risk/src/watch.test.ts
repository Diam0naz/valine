import { test } from "node:test";
import assert from "node:assert/strict";
import { checkWatchLevel, crossed, reviewTrade } from "./watch.ts";

test("crossed fires at and past the level, from the watched side", () => {
  assert.equal(crossed("below", 180, 181), false);
  assert.equal(crossed("below", 180, 180), true);
  assert.equal(crossed("below", 180, 175), true);
  assert.equal(crossed("above", 200, 199.99), false);
  assert.equal(crossed("above", 200, 200), true);
  assert.equal(crossed("above", 200, 250), true);
});

test("crossed ignores missing or junk prices", () => {
  assert.equal(crossed("below", 180, 0), false);
  assert.equal(crossed("below", 180, NaN), false);
  assert.equal(crossed("above", 0, 100), false);
});

test("checkWatchLevel refuses a watch that would fire right away", () => {
  assert.equal(checkWatchLevel("below", 180, 200), null);
  assert.match(checkWatchLevel("below", 180, 170)!, /already at or below/);
  assert.match(checkWatchLevel("above", 150, 160)!, /already at or above/);
  assert.match(checkWatchLevel("above", -1, 160)!, /positive/);
  // No live price: allow it rather than block on a data outage.
  assert.equal(checkWatchLevel("above", 150, NaN), null);
});

test("reviewTrade: a buy above its invalidation level holds, with P&L", () => {
  const r = reviewTrade({ side: "buy", entryPrice: 100, mark: 110, invalidationPrice: 90 });
  assert.equal(r.verdict, "held");
  assert.ok(Math.abs(r.pnlPct! - 10) < 1e-9);
});

test("reviewTrade: a buy at or below its level is invalidated", () => {
  assert.equal(reviewTrade({ side: "buy", entryPrice: 100, mark: 90, invalidationPrice: 90 }).verdict, "invalidated");
  assert.equal(reviewTrade({ side: "buy", entryPrice: 100, mark: 80, invalidationPrice: 90 }).verdict, "invalidated");
});

test("reviewTrade: a sell is right when the price falls, wrong above its level", () => {
  const down = reviewTrade({ side: "sell", entryPrice: 100, mark: 80, invalidationPrice: 120 });
  assert.equal(down.verdict, "held");
  assert.ok(Math.abs(down.pnlPct! - 20) < 1e-9);
  assert.equal(reviewTrade({ side: "sell", entryPrice: 100, mark: 125, invalidationPrice: 120 }).verdict, "invalidated");
});

test("reviewTrade: invalidation is sticky once seen", () => {
  const r = reviewTrade({ side: "buy", entryPrice: 100, mark: 130, invalidationPrice: 90, alreadyInvalidated: true });
  assert.equal(r.verdict, "invalidated");
  assert.ok(r.pnlPct! > 0);
});

test("reviewTrade: no level or no price says so", () => {
  assert.equal(reviewTrade({ side: "buy", entryPrice: 100, mark: 110 }).verdict, "no_level");
  const r = reviewTrade({ side: "buy", entryPrice: 100, mark: null, invalidationPrice: 90 });
  assert.equal(r.verdict, "no_price");
  assert.equal(r.pnlPct, null);
});
