import { test } from "node:test";
import assert from "node:assert/strict";
import { sideOk, snapPrice } from "./levels.ts";

test("dragged prices snap to five significant figures", () => {
  assert.equal(snapPrice(57.423871), 57.424);
  assert.equal(snapPrice(0.00000190123456), 0.0000019012);
  assert.equal(snapPrice(45123.987), 45124);
});

test("wrong-if and target must sit on the right side of the price", () => {
  const buy = { side: "buy" as const, entry: 100 };
  const sell = { side: "sell" as const, entry: 100 };
  assert.equal(sideOk(buy, "wrongIf", 95), true);
  assert.equal(sideOk(buy, "wrongIf", 105), false);
  assert.equal(sideOk(buy, "target", 110), true);
  assert.equal(sideOk(buy, "target", 90), false);
  assert.equal(sideOk(sell, "wrongIf", 105), true);
  assert.equal(sideOk(sell, "target", 90), true);
});
