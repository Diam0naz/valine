import { test } from "node:test";
import assert from "node:assert/strict";
import type { PaperOverlay, YieldBook } from "./model.ts";
import { yieldAlerts } from "./watch.ts";

const MINT = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const OPEN = new Date("2026-12-16T15:00:00Z"); // Wed 10:00 New York
const SAT = new Date("2026-12-19T15:00:00Z");
const carry: PaperOverlay = {
  id: "c1", kind: "borrow_carry", symbol: "SPYx", mint: MINT, positionUsd: 1000, entryPrice: 600, apy: -0.005,
  ltv: 0.375, borrowUsd: 375, liquidationPrice: 300, openedAt: 0,
};
const lend: PaperOverlay = { id: "l1", kind: "lend", symbol: "SPYx", mint: MINT, positionUsd: 1000, entryPrice: 600, apy: 0.002, openedAt: 0 };
const book = (supplyApy: number): YieldBook => ({
  at: "", venue: "Kamino", market: "m", marketName: "xStocks", prices: {},
  usdc: { supplyApy: 0.047, borrowApy: 0.062, reserve: "u" },
  assets: [{ symbol: "SPYx", mint: MINT, reserve: "r", supplyApy, borrowApy: 0.04, supplyUsd: 1, borrowUsd: 0, usdcMaxLtv: 0.73, usdcLiquidationLtv: 0.75 }],
});

test("liquidation: warn inside 15%, alert once through", () => {
  const keys = (mark: number) => yieldAlerts([carry], { [MINT]: mark }, null, OPEN).map((s) => s.key);
  assert.deepEqual(keys(600), []);
  assert.deepEqual(keys(330), ["yield:near:c1"]);
  assert.deepEqual(keys(290), ["yield:liq:c1"]);
});

test("rate drop on a lend overlay, negative carry and market close on a borrow", () => {
  assert.deepEqual(yieldAlerts([lend], {}, book(0.003), OPEN), []);
  assert.deepEqual(yieldAlerts([lend], {}, book(0.0009), OPEN).map((s) => s.key), ["yield:rate:l1"]);
  const sat = yieldAlerts([carry], { [MINT]: 600 }, book(0.001), SAT).map((s) => s.key);
  assert.deepEqual(sat, ["yield:carry:c1:2026-12-19", "yield:closed:c1:2026-12-19"]);
});
