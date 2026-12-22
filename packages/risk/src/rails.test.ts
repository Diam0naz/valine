import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PRICE_AGE_MS,
  checkTrade,
  closedTrades,
  drawdownOf,
  ladderSettings,
  ladderStatus,
  parseStep,
  priceOf,
  usdToMicros,
  winRange,
  type Fill,
} from "./index.ts";

const S = { maxTradeUsd: 50, dailyLossCapUsd: 40, walletWarnPct: 20, drawdownStopUsd: 100 };
const $ = usdToMicros;
const ok = { trade: $(10), lossToday: 0n, maxLoss: $(1), wallet: $(1000) };
const codes = (r: ReturnType<typeof checkTrade>) => r.violations.map((v) => v.code);

/* ----------------------------------------------------------- kill switch */

test("kill switch blocks every order, exits included", () => {
  assert.deepEqual(codes(checkTrade({ ...ok, killSwitch: true }, S)), ["kill_switch"]);
  assert.equal(checkTrade({ ...ok, killSwitch: true, exit: true }, S).ok, false);
  assert.equal(checkTrade({ ...ok, killSwitch: false }, S).ok, true);
});

/* ----------------------------------------------------------- stale price */

test("stale price: over 60 seconds is refused, at 60 is fine, unknown isn't checked", () => {
  assert.equal(checkTrade({ ...ok, priceAgeMs: MAX_PRICE_AGE_MS }, S).ok, true);
  assert.deepEqual(codes(checkTrade({ ...ok, priceAgeMs: MAX_PRICE_AGE_MS + 1 }, S)), ["stale_price"]);
  assert.equal(checkTrade({ ...ok, priceAgeMs: 61_000, exit: true }, S).ok, false, "a stale exit quote is still stale");
  assert.deepEqual(codes(checkTrade({ ...ok, priceAgeMs: NaN }, S)), ["stale_price"]);
  assert.deepEqual(codes(checkTrade({ ...ok, priceAgeMs: -5 }, S)), ["stale_price"], "a price from the future is junk");
  assert.equal(checkTrade(ok, S).ok, true);
});

/* --------------------------------------------------------- drawdown stop */

test("drawdown stop refuses new trades at the limit, not exits", () => {
  assert.equal(checkTrade({ ...ok, drawdown: $(99) }, S).ok, true);
  assert.deepEqual(codes(checkTrade({ ...ok, drawdown: $(100) }, S)), ["drawdown_stop"]);
  assert.equal(checkTrade({ ...ok, drawdown: $(500), exit: true }, S).ok, true);
});

const M = "Mint1111111111111111111111111111111111111";
const N = "Mint2222222222222222222222222222222222222";
const fill = (at: number, side: "buy" | "sell", mint: string, tokens: number, usd: number): Fill => ({
  at,
  side,
  mint,
  decimals: 6,
  amount: BigInt(Math.round(tokens * 1e6)),
  usd: $(usd),
});

test("closed trades: each sell against the running average cost", () => {
  const fills = [fill(1, "buy", M, 10, 100), fill(2, "buy", M, 10, 300), fill(3, "sell", M, 10, 250), fill(4, "sell", M, 10, 150)];
  // average cost $20 a token: +50 then -50
  assert.deepEqual(closedTrades(fills).map((c) => c.pnl), [$(50), $(-50)]);
  assert.deepEqual(closedTrades(fills, 3).map((c) => c.pnl), [], "sells with no buy since the cut-off close nothing known");
});

test("drawdown: best point minus now, with open positions at the mark", () => {
  const fills = [fill(1, "buy", M, 10, 100), fill(2, "sell", M, 10, 180), fill(3, "buy", N, 10, 100)];
  // realized +80 is the peak; N bought at $10, now $4: open -60, so now +20 and 60 below the peak
  const d = drawdownOf(fills, { [N]: priceOf(4) });
  assert.equal(d.peak, $(80));
  assert.equal(d.current, $(20));
  assert.equal(d.drawdown, $(60));
  // an earlier best seen by the app (open gain later given back) counts
  assert.equal(drawdownOf(fills, { [N]: priceOf(4) }, 0, $(120)).drawdown, $(100));
  // resuming after the losing buy starts from zero: only N counts, and it's down 60 from 0
  assert.equal(drawdownOf(fills, { [N]: priceOf(4) }, 3).drawdown, $(60));
  // unpriced positions count at cost
  assert.equal(drawdownOf(fills, {}).drawdown, 0n);
});

/* ---------------------------------------------------------------- ladder */

test("ladder: a tenth of the dollar limits at the small live step, never under a dollar", () => {
  const s = ladderSettings(S, 1);
  assert.deepEqual(s, { maxTradeUsd: 5, dailyLossCapUsd: 4, walletWarnPct: 20, drawdownStopUsd: 10 });
  assert.equal(ladderSettings({ ...S, maxTradeUsd: 3 }, 1).maxTradeUsd, 1);
  assert.deepEqual(ladderSettings(S, 2), S);
  assert.deepEqual(ladderSettings(S, 0), S);
  // the scaled limits really bite: $10 is fine at full limits and refused at the small step
  assert.equal(checkTrade(ok, ladderSettings(S, 2)).ok, true);
  assert.deepEqual(codes(checkTrade(ok, ladderSettings(S, 1))), ["max_trade"]);
});

test("ladder: junk steps are paper", () => {
  assert.equal(parseStep(undefined), 0);
  assert.equal(parseStep("2"), 0);
  assert.equal(parseStep(3), 0);
  assert.equal(parseStep(2), 2);
});

test("win range: wide with few trades, narrow with many", () => {
  const few = winRange(3, 5)!;
  const many = winRange(300, 500)!;
  assert.ok(few.high - few.low > 0.5);
  assert.ok(many.high - many.low < 0.1);
  assert.ok(many.low < 0.6 && many.high > 0.6);
  assert.equal(winRange(0, 0), null);
});

test("ladder: steps unlock by paper record, never by themselves", () => {
  const none = { paperTrades: 0, paperWins: 0, paperClosed: 0, liveWins: 0, liveClosed: 0 };
  assert.equal(ladderStatus(0, none).canStepUp, null);
  assert.match(ladderStatus(0, none).missing.join(";"), /20 more paper trades/);
  assert.equal(ladderStatus(0, { ...none, paperTrades: 20, paperClosed: 5, paperWins: 3 }).canStepUp, 1);
  const s1 = ladderStatus(1, { paperTrades: 50, paperClosed: 15, paperWins: 8, liveClosed: 10, liveWins: 5 });
  assert.equal(s1.canStepUp, 2);
  assert.equal(ladderStatus(2, { paperTrades: 99, paperClosed: 50, paperWins: 30, liveClosed: 40, liveWins: 20 }).canStepUp, null);
});

test("ladder: drift when live results fall clearly below paper", () => {
  const rec = { paperTrades: 80, paperClosed: 40, paperWins: 28, liveClosed: 20, liveWins: 4 };
  const s = ladderStatus(1, rec);
  assert.equal(s.drift, true);
  assert.equal(s.canStepUp, null, "no step up while drifting");
  assert.equal(ladderStatus(1, { ...rec, liveWins: 12 }).drift, false);
  assert.equal(ladderStatus(1, { ...rec, liveClosed: 5, liveWins: 0 }).drift, false, "too few live trades to judge");
  assert.equal(ladderStatus(0, rec).drift, false, "paper can't drift from itself");
});
