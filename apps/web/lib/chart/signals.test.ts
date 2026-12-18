import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bar, Rule } from "../lab/engine.ts";
import { MIN_CONTEXT, ruleChanges, startIndex, tickBar } from "./signals.ts";

const bars = (closes: number[]): Bar[] =>
  closes.map((c, i) => ({ time: i * 86400, open: c, high: c, low: c, close: c }));

// In when the close is above 10, out otherwise.
const above10: Rule = { id: "t", name: "t", warmup: 1, target: (b) => (b[b.length - 1]!.close > 10 ? 1 : 0) };

test("a change is decided at a close and filled on the next bar", () => {
  const ch = ruleChanges(bars([9, 11, 12, 8, 13]), above10);
  assert.deepEqual(ch, [
    { time: 2 * 86400, from: 0, to: 1 },
    { time: 4 * 86400, from: 1, to: 0 },
  ]);
});

test("the forming last bar decides nothing", () => {
  assert.deepEqual(ruleChanges(bars([9, 9, 11]), above10), []);
});

test("rules that remember state get one state across the bars", () => {
  let calls = 0;
  const counter: Rule = { id: "c", name: "c", warmup: 1, target: (_b, st) => ((st.n = (st.n ?? 0) + 1), calls++, st.n >= 3 ? 1 : 0) };
  const ch = ruleChanges(bars([1, 1, 1, 1, 1]), counter);
  assert.equal(calls, 4);
  assert.deepEqual(ch, [{ time: 3 * 86400, from: 0, to: 1 }]);
});

test("small changes are left out", () => {
  const drift: Rule = { id: "d", name: "d", warmup: 1, target: (b) => b.length * 0.02 };
  assert.ok(ruleChanges(bars(Array(10).fill(1)), drift).every((c) => Math.abs(c.to - c.from) >= 0.05));
});

test("a replay starts at the picked bar, with context to its left and a bar still hidden", () => {
  const b = Array.from({ length: 200 }, (_, i) => ({ time: i * 60 }));
  assert.equal(startIndex(b, 100 * 60), 100);
  assert.equal(startIndex(b, 100 * 60 + 30), 100);
  assert.equal(startIndex(b, 0), MIN_CONTEXT - 1);
  assert.equal(startIndex(b, 10 ** 9), 198);
  assert.equal(startIndex([], 5), 0);
});

test("a tick moves the forming bar, and opens a new one when its time is up", () => {
  const last = { time: 3600, open: 10, high: 11, low: 9, close: 10, volume: 5 };
  assert.deepEqual(tickBar(last, 12, 3600, 3600 + 100), { ...last, close: 12, high: 12 });
  assert.deepEqual(tickBar(last, 8.5, 3600, 3600 + 100), { ...last, close: 8.5, low: 8.5 });
  assert.deepEqual(tickBar(last, 10.5, 3600, 7200 + 5), { time: 7200, open: 10, high: 10.5, low: 10, close: 10.5, volume: 0 });
});
