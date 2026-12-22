import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RISK, checkTrade, dayPnl, normalizeSettings, priceOf, startOfDay, usdToMicros, type Fill } from "./index.ts";

const S = { maxTradeUsd: 50, dailyLossCapUsd: 40, walletWarnPct: 20, drawdownStopUsd: 150 };
const $ = usdToMicros;

test("defaults are on", () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_RISK);
  assert.ok(DEFAULT_RISK.maxTradeUsd > 0 && DEFAULT_RISK.dailyLossCapUsd > 0);
});

test("normalizeSettings clamps, parses strings, keeps cents and ignores junk", () => {
  const s = normalizeSettings({ maxTradeUsd: "25.129", dailyLossCapUsd: -5, walletWarnPct: 500, extra: 1 });
  assert.deepEqual(s, { maxTradeUsd: 25.12, dailyLossCapUsd: 1, walletWarnPct: 100, drawdownStopUsd: DEFAULT_RISK.drawdownStopUsd });
  assert.deepEqual(normalizeSettings({ maxTradeUsd: NaN, dailyLossCapUsd: "abc", walletWarnPct: null }), DEFAULT_RISK);
  assert.equal(normalizeSettings({ dailyCapUsd: 200 }).dailyLossCapUsd, DEFAULT_RISK.dailyLossCapUsd, "the old spend cap isn't a loss cap");
});

test("a trade within every limit passes", () => {
  const r = checkTrade({ trade: $(10), lossToday: 0n, wallet: $(1000) }, S);
  assert.equal(r.ok, true);
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.lossRoomToday, $(40));
});

test("refuses a trade above the max size; max size is inclusive", () => {
  assert.deepEqual(checkTrade({ trade: $("50.01"), lossToday: 0n, maxLoss: $(1), wallet: $(1000) }, S).violations.map((v) => v.code), ["max_trade"]);
  assert.equal(checkTrade({ trade: $(50), lossToday: 0n, maxLoss: $(5), wallet: $(1000) }, S).ok, true);
});

test("daily loss cap: worst case counts, the whole trade without a wrong-if", () => {
  // $50 with no wrong-if could lose $50, more than the $40 cap
  const r = checkTrade({ trade: $(50), lossToday: 0n, wallet: $(1000) }, S);
  assert.deepEqual(r.violations.map((v) => v.code), ["daily_loss"]);
  assert.match(r.violations[0]!.message, /closer wrong-if/);
  // same trade with a 10% stop risks $5: fine
  assert.equal(checkTrade({ trade: $(50), lossToday: 0n, maxLoss: $(5), wallet: $(1000) }, S).ok, true);
  // down $38 already: only $2 of room
  assert.equal(checkTrade({ trade: $(20), lossToday: $(38), maxLoss: $(3), wallet: $(1000) }, S).ok, false);
  // at the cap: nothing new
  const at = checkTrade({ trade: $(1), lossToday: $(40), maxLoss: 1n, wallet: $(1000) }, S);
  assert.match(at.violations[0]!.message, /No new trades until tomorrow/);
  assert.equal(at.lossRoomToday, 0n);
});

test("exits to stablecoins are never refused by a rail", () => {
  const r = checkTrade({ trade: $(5000), lossToday: $(400), wallet: $(100), exit: true }, S);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings.map((w) => w.code), ["exit"]);
});

test("rejects zero and negative sizes, even for exits", () => {
  for (const trade of [0n, -1n]) {
    assert.deepEqual(checkTrade({ trade, lossToday: 0n, wallet: $(1000) }, S).violations.map((v) => v.code), ["invalid_size"]);
    assert.equal(checkTrade({ trade, lossToday: 0n, exit: true }, S).ok, false);
  }
});

test("wallet share: warns but allows; empty and unknown wallets", () => {
  const r = checkTrade({ trade: $(30), lossToday: 0n, maxLoss: $(3), wallet: $(100) }, S);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings.map((w) => w.code), ["wallet_share"]);
  assert.match(r.warnings[0]!.message, /30%/);
  assert.deepEqual(checkTrade({ trade: $(5), lossToday: 0n, wallet: 0n }, S).warnings.map((w) => w.code), ["wallet_share"]);
  assert.deepEqual(checkTrade({ trade: $(5), lossToday: 0n, wallet: null }, S).warnings.map((w) => w.code), ["wallet_unknown"]);
});

test("checkTrade normalizes the settings it is given", () => {
  assert.equal(checkTrade({ trade: $(60), lossToday: 0n, maxLoss: 1n }, { ...S, maxTradeUsd: NaN }).ok, false); // NaN -> 50
});

const SOL = "So11111111111111111111111111111111111111112";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const DAY0 = Date.UTC(2026, 11, 17);
const H = 3_600_000;

test("dayPnl: realized from today's sells, open from today's buys, gains offset losses", () => {
  const fills: Fill[] = [
    // yesterday: 1 SOL at $60
    { at: DAY0 - 5 * H, side: "buy", mint: SOL, decimals: 9, amount: 1_000_000_000n, usd: $(60) },
    // today: sell half at $50 -> realized -$5
    { at: DAY0 + 2 * H, side: "buy", mint: BONK, decimals: 5, amount: 10_000_000_000n, usd: $(20) },
    { at: DAY0 + 1 * H, side: "sell", mint: SOL, decimals: 9, amount: 500_000_000n, usd: $(25) },
  ];
  const marks = { [SOL]: priceOf(50), [BONK]: priceOf("0.00015") }; // 100,000 BONK bought for $20, now $15: open -$5
  const p = dayPnl(fills, marks, DAY0);
  assert.equal(p.realized, -$(5));
  assert.equal(p.open, -$(5));
  assert.equal(p.loss, $(10));
  // a winning day counts as zero loss
  assert.equal(dayPnl(fills, { ...marks, [BONK]: priceOf("0.0003") }, DAY0).loss, 0n, "BONK +$10 offsets SOL -$5");
  // yesterday's open position isn't today's loss
  assert.equal(dayPnl(fills.slice(0, 1), marks, DAY0).loss, 0n);
  // selling today's lot moves it from open to realized
  const sold = dayPnl([...fills, { at: DAY0 + 3 * H, side: "sell", mint: BONK, decimals: 5, amount: 10_000_000_000n, usd: $(15) }], marks, DAY0);
  assert.equal(sold.realized, -$(10));
  assert.equal(sold.open, 0n);
});

test("startOfDay respects the local timezone", () => {
  const now = Date.UTC(2026, 11, 16, 0, 30); // 00:30 UTC = 01:30 in UTC+1
  assert.equal(startOfDay(now, 0), Date.UTC(2026, 11, 16));
  assert.equal(startOfDay(now, -60), Date.UTC(2026, 11, 15, 23));
  assert.equal(startOfDay(now, 300), Date.UTC(2026, 11, 15, 5));
});
