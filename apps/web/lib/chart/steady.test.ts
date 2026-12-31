import { test } from "node:test";
import assert from "node:assert/strict";
import { findAnchor, pctFromAnchor, scaled, stickyRange } from "./steady.ts";
import type { Candle } from "./types.ts";

const bar = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close, volume: 0 });

test("the axis holds still while the bars fit and fill most of it", () => {
  const prev = { minValue: 90, maxValue: 110 };
  assert.deepEqual(stickyRange(prev, { minValue: 92, maxValue: 108 }), prev, "a small pan doesn't move it");
});

test("the axis grows just enough when bars would leave it", () => {
  assert.deepEqual(stickyRange({ minValue: 90, maxValue: 110 }, { minValue: 95, maxValue: 114 }), { minValue: 90, maxValue: 114 });
});

test("the axis refits when the bars shrink well inside it, or after a far jump", () => {
  assert.deepEqual(stickyRange({ minValue: 90, maxValue: 110 }, { minValue: 99, maxValue: 101 }), { minValue: 99, maxValue: 101 });
  assert.deepEqual(stickyRange({ minValue: 90, maxValue: 110 }, { minValue: 200, maxValue: 220 }), { minValue: 200, maxValue: 220 });
  assert.deepEqual(stickyRange(null, { minValue: 1, maxValue: 2 }), { minValue: 1, maxValue: 2 });
});

test("the anchor is the first bar both tokens have, at or after the start", () => {
  const main = [bar(1, 10), bar(2, 11), bar(3, 12), bar(4, 13)];
  const other = [bar(3, 200), bar(4, 210)];
  assert.deepEqual(findAnchor(main, other, 1), { time: 3, main: 12, other: 200 });
  assert.deepEqual(findAnchor(main, other, 4), { time: 4, main: 13, other: 210 });
  assert.equal(findAnchor(main, other, 5), null);
});

test("both lines meet at the anchor and the other token's % change reads true", () => {
  const a = { time: 3, main: 12, other: 200 };
  assert.equal(scaled(200, a), 12, "they meet at the anchor");
  assert.ok(Math.abs(pctFromAnchor(scaled(220, a), a) - 10) < 1e-9, "the other token up 10% reads +10%");
  assert.ok(Math.abs(pctFromAnchor(15, a) - 25) < 1e-9, "this token from 12 to 15 reads +25%");
});

test("the anchor doesn't move when older history loads or when the view scrolls", () => {
  const main = [bar(3, 12), bar(4, 13), bar(5, 14)];
  const other = [bar(3, 200), bar(4, 210), bar(5, 220)];
  const before = findAnchor(main, other, 4)!;
  const older = [bar(1, 9), bar(2, 10), ...main];
  const otherOlder = [bar(1, 150), bar(2, 160), ...other];
  assert.deepEqual(findAnchor(older, otherOlder, 4), before);
});
