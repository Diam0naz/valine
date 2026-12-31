import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROTECT, PRESETS, SOL_GAS_RESERVE, SOL_MINT, USDC_MINT, allocate, dangers, entries, exitPlan, isExit, paperCash, paperHoldings, rebalancePlan, viewFor, type Holding } from "./model.ts";

const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const H: Holding[] = [
  { mint: SOL_MINT, symbol: "SOL", amount: 10, usd: 500 },
  { mint: BONK, symbol: "BONK", amount: 1e8, usd: 400 },
  { mint: JUP, symbol: "JUP", amount: 200, usd: 50 },
  { mint: USDC_MINT, symbol: "USDC", amount: 50, usd: 50 },
];

test("exits into stables are recognised", () => {
  assert.equal(isExit(BONK, USDC_MINT), true);
  assert.equal(isExit(USDC_MINT, BONK), false);
  assert.equal(isExit(USDC_MINT, USDC_MINT), false);
});

test("allocation by bucket", () => {
  const a = allocate(H);
  assert.equal(a.total, 1000);
  assert.equal(a.byBucket.sol.pct, 50);
  assert.equal(a.byBucket.alt.pct, 40);
  assert.equal(a.byBucket.major.pct, 5);
  assert.equal(a.byBucket.stable.pct, 5);
});

test("rebalance to defensive: sell the overweight, then buy the underweight; skip what you can't buy", () => {
  const p = rebalancePlan(H, PRESETS.defensive, { driftPct: 2 });
  const sells = p.legs.filter((l) => l.side === "sell");
  const buys = p.legs.filter((l) => l.side === "buy");
  assert.deepEqual(sells.map((l) => l.symbol), ["SOL", "BONK"]);
  assert.equal(Math.round(sells[0]!.usd), 300, "SOL 50% -> 20% sells $300");
  assert.equal(Math.round(sells[1]!.usd), 400, "alts 40% -> 0% sells all BONK");
  assert.deepEqual(buys.map((l) => l.symbol), ["JUP"], "majors 5% -> 10% adds to JUP");
  assert.ok(!rebalancePlan(H, PRESETS.defensive).legs.some((l) => l.side === "buy"), "5 points off is inside the default drift band");
  assert.ok(p.notes.some((n) => n.includes("Stock tokens")), "no stock held: says so instead of guessing one");
  assert.equal(p.legs.indexOf(sells[0]!), 0, "sells come first");
  assert.match(rebalancePlan(H, { ...PRESETS.defensive, alt: 10 }).notes[0]!, /add up to 110%/);
});

test("exit plan: share of each risk position to USDC, SOL keeps gas, stables untouched", () => {
  const p = exitPlan(H, 100);
  assert.deepEqual(p.legs.map((l) => l.symbol), ["SOL", "BONK", "JUP"]);
  assert.ok(Math.abs(p.legs[0]!.amount! - (10 - SOL_GAS_RESERVE)) < 1e-9);
  assert.equal(exitPlan(H, 50).legs[1]!.amount, 5e7);
  assert.deepEqual(exitPlan(H, 100, { only: [BONK] }).legs.map((l) => l.symbol), ["BONK"]);
});

test("dangers: drawdown from peak, crash in the hour, position far below entry", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const m = 60_000;
  const value = [
    { at: now - 300 * m, usd: 1000 },
    { at: now - 61 * m, usd: 950 },
    { at: now, usd: 850 },
  ];
  const sol = [{ at: now - 60 * m, usd: 60 }, { at: now, usd: 55 }];
  const d = dangers({ now, value, sol, positions: [{ mint: BONK, symbol: "BONK", entry: 2e-5, price: 1.2e-5, usd: 40 }] }, DEFAULT_PROTECT);
  assert.deepEqual(d.map((x) => x.kind), ["drawdown", "crash", "crash", "position"]);
  assert.match(d[0]!.text, /15\.0% below its 24h peak/);
  assert.equal(d[3]!.severity, "alert", "40% loss is past 1.6x the 25% threshold");
  assert.deepEqual(d[3]!.mints, [BONK]);
  assert.deepEqual(dangers({ now, value: [{ at: now, usd: 1000 }], sol: [], positions: [] }, DEFAULT_PROTECT), [], "no history, no alarm");
});

test("entry prices and paper positions from the journal", () => {
  const j = [
    { mode: "paper", status: "filled", side: "sell" as const, mint: BONK, entryPrice: 3e-5, input: { mint: BONK, symbol: "BONK" }, output: { mint: USDC_MINT, symbol: "USDC" }, inAmount: 5e5, outAmount: 15 },
    { mode: "paper", status: "filled", side: "buy" as const, mint: BONK, entryPrice: 2e-5, input: { mint: USDC_MINT, symbol: "USDC" }, output: { mint: BONK, symbol: "BONK" }, inAmount: 20, outAmount: 1e6 },
  ]; // newest first, like the app's journal
  assert.deepEqual(entries(j, "paper"), { [BONK]: 2e-5 });
  assert.deepEqual(paperHoldings(j), [{ mint: BONK, symbol: "BONK", amount: 5e5 }], "paper USDC went negative and is dropped");
});

test("exits use exact raw units when the balance is known", () => {
  const withRaw: Holding[] = [
    { mint: SOL_MINT, symbol: "SOL", amount: 10, usd: 500, raw: "10000000000", decimals: 9 },
    { mint: BONK, symbol: "BONK", amount: 1e8, usd: 400, raw: "10000000000000", decimals: 5 },
  ];
  const half = exitPlan(withRaw, 50);
  assert.equal(half.legs.find((l) => l.symbol === "BONK")!.amountRaw, "5000000000000");
  assert.equal(half.legs.find((l) => l.symbol === "SOL")!.amountRaw, "5000000000");
  assert.equal(exitPlan(withRaw, 100).legs[0]!.amountRaw, "9980000000", "all SOL but the 0.02 gas reserve");
});


test("the paper account pays for buys and banks sells in stables", () => {
  const usdc = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" };
  const jup = { mint: "JUP" };
  const j = [
    { mode: "paper", status: "filled", input: usdc, output: jup, inAmount: 100, outAmount: 250 },
    { mode: "paper", status: "filled", input: jup, output: usdc, inAmount: 100, outAmount: 48 },
    { mode: "paper", status: "failed", input: usdc, output: jup, inAmount: 500, outAmount: 0 },
    { mode: "live", status: "filled", input: usdc, output: jup, inAmount: 40, outAmount: 99 },
  ];
  assert.deepEqual(paperCash(j, 1000), { start: 1000, cash: 948, trades: 2 });
});

test("the portfolio shows paper on Devnet and the wallet on Mainnet unless chosen", () => {
  assert.equal(viewFor("auto", "devnet", true), "paper");
  assert.equal(viewFor("auto", "mainnet", true), "wallet");
  assert.equal(viewFor("wallet", "devnet", true), "wallet");
  assert.equal(viewFor("wallet", "mainnet", false), "paper");
});
