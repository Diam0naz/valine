import { test } from "node:test";
import assert from "node:assert/strict";
import { amountFor, formatUsd, fromUnits, maxLossAt, priceFrom, priceOf, toUnits, usdToMicros, valueOf } from "./money.ts";

test("decimal parsing is exact: no float drift", () => {
  assert.equal(toUnits("0.1", 6) + toUnits("0.2", 6), toUnits("0.3", 6), "0.1 + 0.2 is 0.3 here");
  assert.equal(toUnits(0.1, 6) + toUnits(0.2, 6), 300_000n);
  assert.equal(toUnits(1.9e-6, 12), 1_900_000n, "exponent notation");
  assert.equal(toUnits(1.5e21, 0), 1_500_000_000_000_000_000_000n);
  assert.equal(toUnits("12.3456789", 6), 12_345_678n, "extra places round toward zero");
  assert.equal(toUnits("-2.5", 2), -250n);
  assert.equal(toUnits("7", 9), 7_000_000_000n);
  assert.throws(() => toUnits("1,000", 6));
  assert.throws(() => toUnits(NaN, 6));
  assert.equal(fromUnits(1_500_000n, 6), "1.5");
  assert.equal(fromUnits(-250n, 2), "-2.5");
});

test("value and amount conversions are integer and round down", () => {
  const sol = priceOf("56.94"); // per SOL, 9 decimals
  assert.equal(valueOf(1_000_000_000n, 9, sol), 56_940_000n, "1 SOL is $56.94");
  assert.equal(amountFor(usdToMicros(10), 9, sol), 175_623_463n, "$10 of SOL, rounded down");
  const bonk = priceOf(0.000001901); // 5 decimals
  assert.equal(valueOf(1_000_000_000n, 5, bonk), 19_010n, "10,000 BONK is $0.019");
  assert.equal(priceFrom(usdToMicros("56.94"), 1_000_000_000n, 9), sol);
});

test("max loss: the distance to wrong-if, or everything without one", () => {
  assert.equal(maxLossAt(usdToMicros(200), priceOf(100), priceOf(95)), usdToMicros(10));
  assert.equal(maxLossAt(usdToMicros(200), priceOf(100), null), usdToMicros(200));
  assert.equal(maxLossAt(usdToMicros(200), priceOf(100), priceOf(110)), usdToMicros(20), "a sell's wrong-if above");
});

test("display formatting", () => {
  assert.equal(formatUsd(usdToMicros("1234567.899")), "$1,234,567.89");
  assert.equal(formatUsd(-usdToMicros("5")), "-$5.00");
  assert.equal(formatUsd(0n), "$0.00");
});
