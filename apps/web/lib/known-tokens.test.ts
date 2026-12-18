import { test } from "node:test";
import assert from "node:assert/strict";
import { KNOWN_MINTS, knownMint, normSymbol } from "./known-tokens.ts";

test("known symbols resolve locally, with or without $, any case", () => {
  assert.equal(knownMint("WIF"), "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", "dogwifhat, not the catwifhat look-alike");
  assert.equal(knownMint("$wif"), knownMint("WIF"));
  assert.equal(knownMint(" bonk "), "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  assert.equal(knownMint("NOTATOKEN"), undefined);
  assert.equal(normSymbol("$WIF"), "WIF");
  assert.ok(Object.values(KNOWN_MINTS).every((m) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)));
});
