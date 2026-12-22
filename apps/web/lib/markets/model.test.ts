import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assetClassOf,
  DEFAULT_FILTER,
  gapOf,
  gapStatus,
  issuerOf,
  summarize,
  tickerOf,
  tradePrompt,
  viewRows,
  type MarketRow,
  type MarketStatus,
  type MarketsBook,
} from "./model.ts";

const NOW = 1_797_000_000;
const OPEN: MarketStatus = { open: true, session: "regular", holiday: null };
const CLOSED: MarketStatus = { open: false, session: null, holiday: null };

const row = (over: Partial<MarketRow>): MarketRow => ({
  mint: "M",
  symbol: "TSLAx",
  name: "Tesla xStock",
  issuer: "xstocks",
  ticker: "TSLA",
  assetClass: "stock",
  tokenPrice: 101,
  token24hPct: 1,
  liquidityUsd: 500_000,
  volume24hUsd: 100_000,
  realPrice: 100,
  realAt: NOW - 60,
  ...over,
});

const book = (rows: MarketRow[], market = OPEN): MarketsBook => ({ at: "", market, realPrices: true, pending: 0, rows });

test("issuer comes from Jupiter's tags", () => {
  assert.equal(issuerOf(["stocks", "rwa", "xstocks"]), "xstocks");
  assert.equal(issuerOf(["stocks", "Ondo"]), "ondo");
  assert.equal(issuerOf(["stocks"]), "other");
  assert.equal(issuerOf(undefined), "other");
});

test("ticker strips the issuer suffix and keeps share classes", () => {
  assert.equal(tickerOf("TSLAx", "xstocks"), "TSLA");
  assert.equal(tickerOf("TSLAon", "ondo"), "TSLA");
  assert.equal(tickerOf("BRK.Bx", "xstocks"), "BRK.B");
  assert.equal(tickerOf("GOOGLx", "xstocks"), "GOOGL");
  assert.equal(tickerOf("SPYx", "xstocks"), "SPY");
});

test("Backpack tokens use the bare ticker", () => {
  // checked against Jupiter's stocks list on 22 Dec 2026: "NVDA - Nvidia - Backpack Securities"
  assert.equal(tickerOf("NVDA", "backpack"), "NVDA");
  assert.equal(tickerOf("BRK.B", "backpack"), "BRK.B");
  assert.equal(tickerOf("tSpaceX", "backpack"), null);
  assert.equal(tickerOf("PAXG", "backpack"), null);
});

test("no ticker for pre-IPO tokens, all-caps symbols and gold", () => {
  assert.equal(tickerOf("OPENAIx", "prestocks"), null);
  assert.equal(tickerOf("PAXG", "other"), null);
  assert.equal(tickerOf("XAUt", "other"), null);
  assert.equal(tickerOf("", "xstocks"), null);
});

test("ETFs by ticker or name", () => {
  assert.equal(assetClassOf("SPY", "SP500 xStock"), "etf");
  assert.equal(assetClassOf("ABCD", "Some Index Fund"), "etf");
  assert.equal(assetClassOf("TSLA", "Tesla xStock"), "stock");
});

test("gap is token over share minus one", () => {
  assert.ok(Math.abs(gapOf({ tokenPrice: 101, realPrice: 100 })! - 0.01) < 1e-12);
  assert.ok(gapOf({ tokenPrice: 99, realPrice: 100 })! < 0);
  assert.equal(gapOf({ tokenPrice: 99, realPrice: null }), null);
  assert.equal(gapOf({ tokenPrice: 99, realPrice: 0 }), null);
});

test("status: live only in the regular session with a fresh price and a deep pool", () => {
  assert.equal(gapStatus(row({}), OPEN, NOW), "tradable");
  assert.equal(gapStatus(row({}), CLOSED, NOW), "drift");
  assert.equal(gapStatus(row({}), { open: true, session: "pre-market", holiday: null }, NOW), "drift");
  assert.equal(gapStatus(row({ realAt: NOW - 3600 }), OPEN, NOW), "drift");
  assert.equal(gapStatus(row({ liquidityUsd: 10_000 }), OPEN, NOW), "thin");
  assert.equal(gapStatus(row({ tokenPrice: 40 }), OPEN, NOW), "check");
  assert.equal(gapStatus(row({ realPrice: null }), OPEN, NOW), "none");
});

test("filters: thin pools hidden by default, direction and size use trusted gaps only", () => {
  const rows = [
    row({ mint: "a", tokenPrice: 102 }),
    row({ mint: "b", tokenPrice: 99.7 }),
    row({ mint: "c", liquidityUsd: 1_000 }),
    row({ mint: "d", tokenPrice: 300 }), // ratio mismatch
  ];
  const b = book(rows);
  assert.deepEqual(viewRows(b, DEFAULT_FILTER, [], NOW).map((r) => r.mint).sort(), ["a", "b", "d"]);
  assert.deepEqual(viewRows(b, { ...DEFAULT_FILTER, direction: "above" }, [], NOW).map((r) => r.mint), ["a"]);
  assert.deepEqual(viewRows(b, { ...DEFAULT_FILTER, minGap: 0.01 }, [], NOW).map((r) => r.mint), ["a"]);
  assert.deepEqual(viewRows(b, { ...DEFAULT_FILTER, assetClass: "watchlist" }, ["b"], NOW).map((r) => r.mint), ["b"]);
  assert.deepEqual(viewRows(b, { ...DEFAULT_FILTER, tradableOnly: true, hideThin: false }, [], NOW).map((r) => r.mint).sort(), ["a", "b"]);
});

test("sort by widest gap ignores ratio mismatches", () => {
  const b = book([row({ mint: "a", tokenPrice: 101 }), row({ mint: "b", tokenPrice: 97 }), row({ mint: "d", tokenPrice: 300 })]);
  assert.deepEqual(viewRows(b, { ...DEFAULT_FILTER, sort: "widest" }, [], NOW).map((r) => r.mint), ["b", "a", "d"]);
  assert.deepEqual(viewRows(b, { ...DEFAULT_FILTER, sort: "below" }, [], NOW)[0]!.mint, "b");
});

test("summary counts live gaps and finds the widest", () => {
  const s = summarize(book([row({ mint: "a", tokenPrice: 101 }), row({ mint: "b", tokenPrice: 97 }), row({ mint: "c", realPrice: null })]), NOW);
  assert.equal(s.tokens, 3);
  assert.equal(s.priced, 2);
  assert.equal(s.tradable, 2);
  assert.equal(s.above, 1);
  assert.equal(s.below, 1);
  assert.equal(s.widest?.mint, "b");
  assert.equal(summarize(book([row({})], CLOSED), NOW).tradable, 0);
});

test("trade prompt names the mint and only quotes a gap it trusts", () => {
  const r = row({});
  assert.equal(tradePrompt(r, 0.0123, "tradable"), "Buy $10 of TSLAx (mint M). It's 1.23% above the TSLA share.");
  assert.match(tradePrompt(r, -0.02, "drift"), /below the TSLA share \(market closed, vs the last close\)/);
  assert.equal(tradePrompt(r, 1.5, "check"), "Buy $10 of TSLAx (mint M).");
});
