import { test } from "node:test";
import assert from "node:assert/strict";
import { historyCheck, luckCheck, luckyBar, normCdf, normInv, returnStats, variantKey, yearsNeeded } from "./luck.ts";

test("normal CDF and its inverse agree with known values", () => {
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normCdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(normInv(0.975) - 1.959964) < 1e-5);
  assert.ok(Math.abs(normInv(0.001) + 3.090232) < 1e-5);
  for (const p of [0.01, 0.2, 0.5, 0.8, 0.99]) assert.ok(Math.abs(normCdf(normInv(p)) - p) < 1e-6);
});

/** An equity curve from returns. */
const curve = (rets: number[]) => rets.reduce<number[]>((v, r) => [...v, v[v.length - 1]! * (1 + r)], [100]);
/** Deterministic returns: mean `mu`, spread `sd`, alternating noise. */
const rets = (n: number, mu: number, sd: number) => Array.from({ length: n }, (_, i) => mu + sd * Math.sin(i * 1.7) * 1.41);

test("return stats need enough points and some movement", () => {
  assert.equal(returnStats(curve(rets(10, 0.001, 0.01))), null);
  assert.equal(returnStats([100, 100, 100, ...Array(40).fill(100)]), null);
  const s = returnStats(curve(rets(400, 0.001, 0.01)))!;
  assert.equal(s.n, 400);
  assert.ok(s.sharpe > 0.05 && s.sharpe < 0.2);
});

test("the luck bar rises with every extra try and is zero for one", () => {
  assert.equal(luckyBar(1, 400), 0);
  const bars = [2, 5, 20, 100].map((n) => luckyBar(n, 400));
  for (let i = 1; i < bars.length; i++) assert.ok(bars[i]! > bars[i - 1]!);
});

test("the same result can pass on the first try and fail after many", () => {
  const s = returnStats(curve(rets(500, 0.0012, 0.012)))!;
  const first = luckCheck(s, 1);
  const many = luckCheck(s, 200);
  assert.equal(first.pass, true);
  assert.equal(many.pass, false);
  assert.ok(many.barYear > first.barYear);
  assert.match(many.text, /200 variants tried/);
  assert.match(first.text, /Passes the luck check/);
});

test("a losing result never passes", () => {
  const s = returnStats(curve(rets(500, -0.001, 0.01)))!;
  assert.equal(luckCheck(s, 1).pass, false);
});

test("variant keys change with any setting that changes the test", () => {
  const base = { spec: { kind: "preset", id: "x", params: { a: 1 } }, token: "sol", costMultiplier: 1, safetySwitch: false };
  assert.equal(variantKey(base), variantKey({ ...base, token: "SOL" }));
  assert.notEqual(variantKey(base), variantKey({ ...base, spec: { kind: "preset", id: "x", params: { a: 2 } } }));
  assert.notEqual(variantKey(base), variantKey({ ...base, costMultiplier: 2 }));
  assert.notEqual(variantKey(base), variantKey({ ...base, split: 123 }));
});

test("history check: years needed is (3 ÷ Sharpe)², matching 9 years at 1 and 2.25 at 2", () => {
  assert.equal(yearsNeeded(1), 9);
  assert.equal(yearsNeeded(2), 2.25);
  assert.equal(yearsNeeded(0.5), 36);
  assert.equal(yearsNeeded(0), null);
  assert.equal(yearsNeeded(-1), null);
});

test("history check: enough only when the test covered the years needed", () => {
  assert.equal(historyCheck(2, 3).enough, true);
  assert.equal(historyCheck(2, 2).enough, false);
  assert.equal(historyCheck(1, 5).enough, false);
  assert.match(historyCheck(1, 5).text, /about 9\.0 years/);
  assert.equal(historyCheck(-0.3, 20).enough, false, "a losing result never has enough history");
});
