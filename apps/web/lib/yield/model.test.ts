import { test } from "node:test";
import assert from "node:assert/strict";
import { liquidationPrice, overlayPnl, overlaysFor, safeLtv, usMarketOpen, type YieldAsset } from "./model.ts";

const SPY: YieldAsset = {
  symbol: "SPYx", mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", reserve: "r", supplyApy: 0.0009, borrowApy: 0.044,
  supplyUsd: 3e6, borrowUsd: 1e5, usdcMaxLtv: 0.73, usdcLiquidationLtv: 0.75,
};
const OPEN = new Date("2026-12-16T15:00:00Z"); // Wed 10:00 New York
const SAT = new Date("2026-12-19T15:00:00Z");

test("US market hours in New York time, weekends closed", () => {
  assert.equal(usMarketOpen(OPEN), true);
  assert.equal(usMarketOpen(new Date("2026-12-16T14:00:00Z")), false, "9:00 ET is pre-market");
  assert.equal(usMarketOpen(new Date("2026-12-16T21:30:00Z")), false, "after the close");
  assert.equal(usMarketOpen(SAT), false);
});

test("liquidation price and Pulse's safe LTV", () => {
  assert.equal(liquidationPrice(100, 0.375, 0.75), 50);
  assert.equal(safeLtv(SPY), 0.375);
  assert.equal(safeLtv({ usdcMaxLtv: 0.3, usdcLiquidationLtv: 0.9 }), 0.3, "never above the market max");
  assert.equal(safeLtv({ usdcMaxLtv: null, usdcLiquidationLtv: null }), null);
});

test("the ladder: lend works, options have no venue, negative carry is blocked and said plainly", () => {
  const [lend, call, put, carry] = overlaysFor(SPY, { usdc: { supplyApy: 0.047, borrowApy: 0.062, reserve: "u" } }, 1000, 600, { now: OPEN });
  assert.equal(lend!.available, true);
  assert.ok(Math.abs(lend!.incomeUsdYear! - 0.9) < 1e-9);
  assert.equal(call!.available, false);
  assert.equal(put!.available, false);
  assert.equal(carry!.available, false);
  assert.match(carry!.blocked!, /Negative carry/);
  assert.equal(carry!.borrowUsd, 375);
  assert.equal(carry!.liquidationPrice, 300);
  assert.ok(carry!.incomeUsdYear! < 0);
});

test("positive carry is available only while the market is open", () => {
  const usdc = { supplyApy: 0.08, borrowApy: 0.05, reserve: "u" };
  assert.equal(overlaysFor(SPY, { usdc }, 1000, 600, { now: OPEN })[3]!.available, true);
  const weekend = overlaysFor(SPY, { usdc }, 1000, 600, { now: SAT })[3]!;
  assert.equal(weekend.available, false);
  assert.match(weekend.blocked!, /closed/);
});

test("overlay P&L keeps the spot move and the income apart", () => {
  const o = { id: "1", kind: "lend" as const, symbol: "SPYx", mint: SPY.mint, positionUsd: 1000, entryPrice: 100, apy: 0.1, openedAt: 0 };
  const r = overlayPnl(o, 110, 365 * 24 * 3600 * 1000);
  assert.ok(Math.abs(r.income - 100) < 1e-6);
  assert.ok(Math.abs(r.spot! - 100) < 1e-6);
});
