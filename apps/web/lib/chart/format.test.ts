import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtPrice } from "./format.ts";

test("tiny prices count their zeros; normal prices keep plain decimals", () => {
  assert.equal(fmtPrice(0.0000019012), "0.0₅1901");
  assert.equal(fmtPrice(0.000001953), "0.0₅1953");
  assert.equal(fmtPrice(0.0000000123), "0.0₇1230");
  assert.equal(fmtPrice(0.00000000001234), "0.0₁₀1234", "two-digit counts");
  assert.equal(fmtPrice(-0.0000019012), "-0.0₅1901");
  assert.equal(fmtPrice(0.00012345), "0.00012345", "three zeros: plain is still readable");
  assert.equal(fmtPrice(0.0012345), "0.0012345");
  assert.equal(fmtPrice(0.0000099999), "0.0₄1000", "rounding carries into one fewer zero");
  assert.equal(fmtPrice(0.001), "0.0010000", "an exact power of ten");
  assert.equal(fmtPrice(0.19), "0.190000");
  assert.equal(fmtPrice(57.42), "57.4200");
  assert.equal(fmtPrice(0), "0");
  assert.equal(fmtPrice(0.0000019, 8), "0.00000190", "a fixed precision is honoured");
});
