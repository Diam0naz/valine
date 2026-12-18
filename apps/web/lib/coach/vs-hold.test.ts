import { test } from "node:test";
import assert from "node:assert/strict";
import { vsHold } from "./vs-hold.ts";

test("each buy against holding SOL over the same span", () => {
  const DAY = 86_400;
  const sol = [{ time: 0, close: 100 }, { time: DAY, close: 110 }];
  const buys = [
    { at: DAY * 1000 + 5, mint: "A", entryPrice: 2 }, // A: 2 -> 3, +50%; SOL 110 -> 121, +10%
    { at: 5, mint: "B", entryPrice: 10 }, // B: 10 -> 9, -10%; SOL 100 -> 121, +21%
    { at: 5, mint: "C" }, // no entry price: skipped
  ];
  const r = vsHold(buys, { A: 3, B: 9 }, sol, 121)!;
  assert.equal(r.trades, 2);
  assert.equal(r.beat, 1);
  assert.ok(Math.abs(r.mine - 0.2) < 1e-9);
  assert.ok(Math.abs(r.hold - 0.155) < 1e-9);
  assert.equal(vsHold([], {}, sol, 121), null);
});
