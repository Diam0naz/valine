import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RISK, checkTrade, normalizeSettings, spentSince, startOfDay } from "./index.ts";

const S = { maxTradeUsd: 50, dailyCapUsd: 200, walletWarnPct: 20 };

test("defaults are on", () => {
  assert.deepEqual(normalizeSettings(undefined), DEFAULT_RISK);
  assert.ok(DEFAULT_RISK.maxTradeUsd > 0 && DEFAULT_RISK.dailyCapUsd > 0);
});

test("normalizeSettings clamps, parses strings and ignores junk", () => {
  const s = normalizeSettings({ maxTradeUsd: "25", dailyCapUsd: -5, walletWarnPct: 500, extra: 1 });
  assert.deepEqual(s, { maxTradeUsd: 25, dailyCapUsd: 1, walletWarnPct: 100 });
  assert.deepEqual(normalizeSettings({ maxTradeUsd: NaN, dailyCapUsd: "abc", walletWarnPct: null }), DEFAULT_RISK);
});

test("a trade within every limit passes", () => {
  const r = checkTrade({ tradeUsd: 10, spentTodayUsd: 0, walletUsd: 1000 }, S);
  assert.equal(r.ok, true);
  assert.deepEqual(r.violations, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.remainingTodayUsd, 200);
});

test("refuses a trade above the max size", () => {
  const r = checkTrade({ tradeUsd: 50.01, spentTodayUsd: 0, walletUsd: 1000 }, S);
  assert.equal(r.ok, false);
  assert.deepEqual(r.violations.map((v) => v.code), ["max_trade"]);
});

test("max size is inclusive", () => {
  assert.equal(checkTrade({ tradeUsd: 50, spentTodayUsd: 0, walletUsd: 1000 }, S).ok, true);
});

test("refuses a trade that passes the daily cap", () => {
  const r = checkTrade({ tradeUsd: 30, spentTodayUsd: 180, walletUsd: 1000 }, S);
  assert.equal(r.ok, false);
  assert.deepEqual(r.violations.map((v) => v.code), ["daily_cap"]);
  assert.equal(r.remainingTodayUsd, 20);
});

test("reports both violations together", () => {
  const r = checkTrade({ tradeUsd: 100, spentTodayUsd: 150, walletUsd: 1000 }, S);
  assert.deepEqual(r.violations.map((v) => v.code).sort(), ["daily_cap", "max_trade"]);
});

test("rejects zero, negative and non-numeric sizes", () => {
  for (const tradeUsd of [0, -1, NaN, Infinity]) {
    const r = checkTrade({ tradeUsd, spentTodayUsd: 0, walletUsd: 1000 }, S);
    assert.equal(r.ok, false);
    assert.deepEqual(r.violations.map((v) => v.code), ["invalid_size"]);
  }
});

test("warns, but allows, a trade above the wallet share", () => {
  const r = checkTrade({ tradeUsd: 30, spentTodayUsd: 0, walletUsd: 100 }, S);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings.map((w) => w.code), ["wallet_share"]);
  assert.match(r.warnings[0]!.message, /30%/);
});

test("an empty wallet triggers the wallet-share warning", () => {
  const r = checkTrade({ tradeUsd: 5, spentTodayUsd: 0, walletUsd: 0 }, S);
  assert.deepEqual(r.warnings.map((w) => w.code), ["wallet_share"]);
});

test("unknown wallet value gives a softer warning", () => {
  const r = checkTrade({ tradeUsd: 5, spentTodayUsd: 0, walletUsd: null }, S);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings.map((w) => w.code), ["wallet_unknown"]);
});

test("checkTrade normalizes the settings it is given", () => {
  const r = checkTrade({ tradeUsd: 60, spentTodayUsd: 0, walletUsd: 1000 }, { ...S, maxTradeUsd: NaN });
  assert.equal(r.ok, false); // NaN falls back to the 50 default
});

test("spentSince sums fills from the cutoff and skips bad rows", () => {
  const fills = [
    { at: 1000, usd: 10 },
    { at: 2000, usd: 15 },
    { at: 3000, usd: NaN },
    { at: 4000, usd: -5 },
    { at: 999, usd: 100 },
  ];
  assert.equal(spentSince(fills, 1000), 25);
});

test("startOfDay respects the local timezone", () => {
  const now = Date.UTC(2026, 11, 16, 0, 30); // 00:30 UTC = 01:30 in UTC+1
  assert.equal(startOfDay(now, 0), Date.UTC(2026, 11, 16));
  // UTC+1 (offset -60): local midnight is 23:00 UTC the day before
  assert.equal(startOfDay(now, -60), Date.UTC(2026, 11, 15, 23));
  // UTC-5 (offset 300): 19:30 local on the 15th, midnight is 05:00 UTC on the 15th
  assert.equal(startOfDay(now, 300), Date.UTC(2026, 11, 15, 5));
});
