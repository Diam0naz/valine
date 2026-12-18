import { test } from "node:test";
import assert from "node:assert/strict";
import { fillUsd, fillsOf, todayPnl } from "./journal.ts";
import type { JournalEntry } from "./order-types";

const USDC = { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 };
const SOL = { mint: "So11111111111111111111111111111111111111112", symbol: "SOL", decimals: 9 };
const now = Date.now();
const entry = (e: Partial<JournalEntry>): JournalEntry =>
  ({ id: "x", at: now, mode: "paper", side: "buy", symbol: "SOL", input: USDC, output: SOL, inAmount: 10, outAmount: 0.2, usd: 10, status: "filled", why: "", ...e }) as JournalEntry;

test("fills: exact fields when present, older entries converted once", () => {
  const [a, b] = fillsOf([entry({ outRaw: "200000000", usdMicros: "10000000" }), entry({ outAmount: 0.1, usd: 5 })], "paper");
  assert.equal(a!.amount, 200_000_000n);
  assert.equal(a!.usd, 10_000_000n);
  assert.equal(b!.amount, 100_000_000n, "0.1 SOL from the display number, exactly");
  assert.equal(b!.usd, 5_000_000n);
  assert.equal(fillsOf([entry({ mode: "live" })], "paper").length, 0);
});

test("the USD size of a fill is the stablecoin side when there is one", () => {
  assert.equal(fillUsd({ input: USDC, output: SOL }, "10000000", "200000000", "9990000"), "10000000");
  assert.equal(fillUsd({ input: SOL, output: USDC }, "200000000", "9950000", "9990000"), "9950000");
  assert.equal(fillUsd({ input: SOL, output: { mint: "JUP", decimals: 6 } }, "1", "2", "9990000"), "9990000");
});

test("today's loss: a buy today marked down", () => {
  const j = [entry({ outRaw: "200000000", usdMicros: "10000000" })]; // 0.2 SOL for $10, i.e. $50/SOL
  assert.equal(todayPnl(j, "paper", { [SOL.mint]: 45 }, now).loss, 1_000_000n, "now $45: lost $1");
  assert.equal(todayPnl(j, "paper", { [SOL.mint]: 55 }, now).loss, 0n);
});
