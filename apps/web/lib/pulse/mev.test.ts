import { test } from "node:test";
import assert from "node:assert/strict";
import { assessMev, auditFill, capFor, shouldCap } from "./mev.ts";

test("cap covers the quote's impact with headroom, within the floor and ceiling", () => {
  assert.equal(capFor(0.01), 32);
  assert.equal(capFor(null), 30);
  assert.equal(capFor(-1), 180);
  assert.equal(capFor(10), 300);
});

test("a small order in a deep pool is low risk; Jupiter's loose slippage gets capped", () => {
  const c = assessMev({ usd: 20, priceImpactPct: 0.02, slippageBps: 50, liquidityUsd: 50_000_000, hops: 1 });
  assert.equal(c.risk, "low");
  assert.equal(c.split, 1);
  assert.equal(shouldCap(c), true);
  assert.ok(Math.abs(c.exposureUsd - 0.1) < 1e-9);
});

test("a big order in a thin pool is high risk and should be split", () => {
  const c = assessMev({ usd: 5_000, priceImpactPct: -2.5, slippageBps: 300, liquidityUsd: 200_000, hops: 3 });
  assert.equal(c.risk, "high");
  assert.ok(c.split > 1);
  assert.ok(c.reasons.some((r) => /liquidity/.test(r)));
});

test("fill audit: normal, better, and suspicious shortfalls", () => {
  assert.equal(auditFill(100, 100.2, 50)!.suspicious, false);
  assert.match(auditFill(100, 100.2, 50)!.text, /better/);
  assert.equal(auditFill(100, 99.9, 50)!.suspicious, false);
  const bad = auditFill(100, 99.4, 50)!;
  assert.equal(bad.shortfallBps, 60);
  assert.equal(bad.suspicious, true);
  assert.equal(auditFill(0, 1, 50), null);
});
