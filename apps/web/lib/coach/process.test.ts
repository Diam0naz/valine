import { test } from "node:test";
import assert from "node:assert/strict";
import { CALLS, checkPlan, compareReads, readContext, scoreProcess, sizeFromRisk } from "./process.ts";

test("five calls, in order, each split between you and the app", () => {
  assert.deepEqual(CALLS.map((c) => c.id), ["context", "thesis", "wrongIf", "size", "review"]);
  assert.ok(CALLS.every((c) => c.you && c.app && c.rule && c.question));
});

test("context: the app reads the regime, the trader calls it", () => {
  assert.equal(readContext({ fearGreed: 50, solChange24h: 1, drawdownPct: 0, alerts: 0 }).suggest, "trade");
  const r = readContext({ fearGreed: 8, solChange24h: -9, drawdownPct: 12, alerts: 1 });
  assert.equal(r.regime, "stressed");
  assert.equal(r.suggest, "sit_out");
  assert.ok(r.reasons.some((x) => x.includes("revenge")));
});

test("plan check blocks missing calls and wrong-side stops, teaches with warnings", () => {
  const ok = { side: "buy" as const, entry: 100, wrongIf: 95, thesis: "Bounce off the 95 support because volume dried up", riskPct: 1, context: "trade" as const };
  assert.deepEqual(checkPlan(ok), []);
  assert.deepEqual(checkPlan({ ...ok, wrongIf: 105 }).map((i) => [i.call, i.level]), [["wrongIf", "block"]]);
  assert.deepEqual(checkPlan({ ...ok, thesis: "SOL go up to the moon soon lol" }).map((i) => i.level), ["warn"], "no because");
  assert.ok(checkPlan({ ...ok, context: "sit_out" })[0]!.text.includes("valid trade decision"));
  assert.match(checkPlan({ ...ok, riskPct: 5 })[0]!.text, /23% of the account/);
  assert.equal(checkPlan({ ...ok, context: null, thesis: "", wrongIf: null, riskPct: null }).length, 4);
});

test("size from risk: 1% of $1000 with a 5% stop is $200, capped by max trade", () => {
  assert.deepEqual(sizeFromRisk({ accountUsd: 1000, riskPct: 1, entry: 100, wrongIf: 95, maxTradeUsd: 500 }), {
    usdMicros: 200_000_000n,
    riskMicros: 10_000_000n,
    usd: 200,
    riskUsd: 10,
    distancePct: 5,
    capped: false,
  });
  assert.equal(sizeFromRisk({ accountUsd: 1000, riskPct: 0.7, entry: 0.3, wrongIf: 0.29, maxTradeUsd: 500 })!.usdMicros, 210_000_000n, "0.1 + 0.2 style inputs stay exact");
  assert.equal(sizeFromRisk({ accountUsd: 1000, riskPct: 1, entry: 100, wrongIf: 95, maxTradeUsd: 50 })!.capped, true);
  assert.equal(sizeFromRisk({ accountUsd: 1000, riskPct: 1, entry: 100, wrongIf: 100, maxTradeUsd: 50 }), null);
});

test("process score: own thesis counts fully, adopted half; focus is the weakest call", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const day = 86_400_000;
  const coach = { context: "trade" as const, ownThesis: true, wrongIf: 95, riskPct: 1, plannedUsd: 50 };
  const s = scoreProcess(
    [
      { status: "filled", side: "buy" as const, at: now - 2 * day, usd: 50, coach, review: { thesis: "right", followed: true, lesson: "x", at: now } },
      { status: "filled", side: "buy" as const, at: now - 3 * day, usd: 50, coach: { ...coach, ownThesis: false } },
      { status: "failed", side: "buy" as const, at: now, usd: 50 },
      { status: "filled", side: "sell" as const, at: now, usd: 500 },
    ],
    now,
  );
  assert.equal(s.trades, 2);
  assert.equal(s.byCall.thesis, 75);
  assert.equal(s.byCall.review, 50);
  assert.equal(s.streak, 1, "the second trade has no review: streak stops");
  assert.equal(s.focus, "review");
});

test("call it first: bias and levels compared with the app's read", () => {
  const app = { trend: "up" as const, supports: [95, 90], resistances: [105, 110], last: 100, atrPct: 1 };
  const good = compareReads({ bias: "up", supports: [95.2], resistances: [104.8] }, app);
  assert.ok(good.score >= 80, `score ${good.score}`);
  assert.equal(good.levels.every((l) => l.matched !== null), true);
  const bad = compareReads({ bias: "down", supports: [102], resistances: [] }, app);
  assert.ok(bad.score < 30);
  assert.ok(bad.tips.some((t) => t.includes("uptrend")));
  assert.ok(bad.tips.some((t) => t.includes("flips roles")));
});
