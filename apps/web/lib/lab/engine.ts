// The backtest lab: test a rule on past daily bars the way docs/context.md asks before anything goes
// live: fit on older years, judge only on years the rule wasn't tuned on, after costs, scored by
// return per unit of worst drawdown. Spot and long-only, as Valine v1 is: exposure is 0..100% of the
// account, never more. Pure: the server feeds it bars, the tests feed it made-up ones.
//
// The method follows Revelio Trading's AI contest judge (github.com/Revelio-Trading/ai-trading-contest,
// MIT): a rule sees only closed bars, its orders fill at the next bar's open, costs are paid on every
// change, and a look-ahead check cuts the data and confirms the rule's past decisions don't change.
//
// Results are analysis, not money that moves: they are JS numbers. Order amounts and rails stay in
// integer units (packages/risk/src/money.ts).

export interface Bar {
  /** unix seconds, the bar's open */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface Rule {
  id: string;
  name: string;
  /** Bars of history the rule needs before its first decision. */
  warmup: number;
  /**
   * Target exposure, 0..1 of the account, decided at the close of the last bar in `bars` (only closed
   * bars are passed). `state` persists across calls for rules that remember entries.
   */
  target: (bars: readonly Bar[], state: Record<string, number>) => number;
}

export interface Costs {
  /** Swap fee per side, basis points. */
  feeBps: number;
  /** Half the spread plus typical price impact per side, basis points. */
  spreadBps: number;
}

/** A spot swap on Jupiter for a liquid token: no exchange fee, a few bps of route and impact. */
export const DEFAULT_COSTS: Costs = { feeBps: 5, spreadBps: 10 };

export interface Metrics {
  startValue: number;
  endValue: number;
  days: number;
  /** compound return a year, decimal */
  cagr: number;
  /** worst fall from a high, decimal */
  maxDrawdown: number;
  /** cagr / maxDrawdown; the contest's score */
  calmar: number | null;
  /** position changes */
  trades: number;
  /** round trips that closed with a gain, after costs */
  winRate: number | null;
  /** completed round trips (in from flat, back to flat; an open one at the end counts at its last value) */
  roundTrips: number;
  /** profit per round trip: the average return of one, after costs, decimal */
  avgTrade: number | null;
  /** average gain of the winning round trips, and average loss of the losing ones (negative), decimal */
  avgWin: number | null;
  avgLoss: number | null;
  /** average win ÷ average loss: how many losses one win pays for */
  payoff: number | null;
  /** the win rate a rule with this payoff needs just to break even: 1 ÷ (1 + payoff) */
  breakEvenWinRate: number | null;
  /** share of days with money in the market */
  exposure: number;
  costsPaid: number;
}

export interface RunResult {
  metrics: Metrics;
  equity: { time: number; value: number }[];
  /** Round trips (in from 0, back to 0): return after costs, decimal. */
  roundTrips: { entry: number; exit: number; ret: number }[];
  /** Days the safety switch kept the rule out. */
  switchedOffDays: number;
}

export interface RunOptions {
  /** First bar time (unix s) that counts; earlier bars are history only. */
  from?: number;
  /** Last bar time (unix s) that counts, inclusive. */
  to?: number;
  costs?: Costs;
  startValue?: number;
  /**
   * The safety switch: keep a paper record of every round trip the rule would make, and stay out while
   * the sum of the last `lookback` paper results is not above zero (once there are that many).
   */
  safetySwitch?: { lookback: number };
}

const DAY = 86_400;

/** Replays `bars` (oldest first) through `rule`. Orders decided at a close fill at the next open. */
export function run(bars: readonly Bar[], rule: Rule, opt: RunOptions = {}): RunResult {
  const costs = opt.costs ?? DEFAULT_COSTS;
  const perSide = (costs.feeBps + costs.spreadBps) / 10_000;
  const start = opt.startValue ?? 10_000;
  const from = opt.from ?? -Infinity;
  const to = opt.to ?? Infinity;
  const state: Record<string, number> = {};

  let cash = start;
  let units = 0;
  let costsPaid = 0;
  let trades = 0;
  const equity: RunResult["equity"] = [];
  const roundTrips: RunResult["roundTrips"] = [];
  let tripStart: number | null = null; // account value when a round trip began

  // Paper record for the safety switch: the rule's own round trips, taken or not.
  const paper: number[] = [];
  let paperIn: number | null = null; // price paid when the paper position opened
  let switchedOffDays = 0;
  let investedDays = 0;

  let pending: number | null = null; // target decided at the previous close
  let inWindow = false;

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    if (bar.time > to) break;
    const counting = bar.time >= from;
    if (counting && !inWindow) inWindow = true;

    // 1. Fill yesterday's decision at today's open.
    if (pending !== null && inWindow) {
      const value = cash + units * bar.open;
      const want = Math.max(0, Math.min(1, pending)) * value;
      const have = units * bar.open;
      let delta = want - have;
      // Spot, no leverage: a buy plus its cost must fit in the cash.
      if (delta > 0) delta = Math.min(delta, Math.max(0, cash) / (1 + perSide));
      if (Math.abs(delta) > value * 1e-6) {
        const cost = Math.abs(delta) * perSide;
        costsPaid += cost;
        trades += 1;
        if (have <= value * 1e-6 && delta > 0) tripStart = value;
        units += delta / bar.open;
        cash -= delta + cost;
        if (units * bar.open <= value * 1e-6) {
          units = 0;
          if (tripStart !== null) roundTrips.push({ entry: tripStart, exit: cash, ret: cash / tripStart - 1 });
          tripStart = null;
        }
      }
    }
    pending = null;

    // 2. Record the day.
    if (inWindow) {
      equity.push({ time: bar.time, value: cash + units * bar.close });
      if (units > 0) investedDays += 1;
    }

    // 3. Decide at this close, from closed bars only.
    if (i + 1 >= rule.warmup) {
      const raw = Math.max(0, Math.min(1, rule.target(bars.slice(0, i + 1), state)));
      // paper record: entries and exits of the rule itself, at the next open, after costs
      const next = bars[i + 1];
      if (next) {
        if (paperIn === null && raw > 0) paperIn = next.open * (1 + perSide);
        else if (paperIn !== null && raw === 0) {
          paper.push((next.open * (1 - perSide)) / paperIn - 1);
          paperIn = null;
        }
      }
      let target = raw;
      const sw = opt.safetySwitch;
      if (sw && paper.length >= sw.lookback) {
        const sum = paper.slice(-sw.lookback).reduce((a, b) => a + b, 0);
        if (sum <= 0) {
          target = 0;
          if (inWindow) switchedOffDays += 1;
        }
      }
      if (inWindow || bars[i + 1]?.time >= from) pending = target;
    }
  }
  if (tripStart !== null && equity.length) {
    const last = equity[equity.length - 1]!.value;
    roundTrips.push({ entry: tripStart, exit: last, ret: last / tripStart - 1 });
  }
  return { metrics: metricsOf(equity, start, trades, roundTrips, costsPaid, investedDays), equity, roundTrips, switchedOffDays };
}

export function metricsOf(
  equity: RunResult["equity"],
  start: number,
  trades: number,
  trips: RunResult["roundTrips"],
  costsPaid: number,
  investedDays: number,
): Metrics {
  const end = equity.length ? equity[equity.length - 1]!.value : start;
  const days = equity.length ? Math.max(1, (equity[equity.length - 1]!.time - equity[0]!.time) / DAY) : 0;
  const cagr = days > 0 && end > 0 ? Math.pow(end / start, 365 / days) - 1 : 0;
  let peak = start;
  let maxDrawdown = 0;
  for (const p of equity) {
    peak = Math.max(peak, p.value);
    maxDrawdown = Math.max(maxDrawdown, 1 - p.value / peak);
  }
  return {
    startValue: start,
    endValue: end,
    days,
    cagr,
    maxDrawdown,
    calmar: maxDrawdown > 0 ? cagr / maxDrawdown : null,
    trades,
    winRate: trips.length ? trips.filter((t) => t.ret > 0).length / trips.length : null,
    ...tradeStats(trips),
    exposure: equity.length ? investedDays / equity.length : 0,
    costsPaid,
  };
}

/**
 * Profit per round trip and the shape of wins and losses (added 31 Dec): a rule that wins 1 time in 10
 * can still pay if each win is big enough, which a win rate alone hides.
 */
export function tradeStats(trips: readonly { ret: number }[]): Pick<Metrics, "roundTrips" | "avgTrade" | "avgWin" | "avgLoss" | "payoff" | "breakEvenWinRate"> {
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const rets = trips.map((t) => t.ret);
  const avgWin = mean(rets.filter((r) => r > 0));
  const avgLoss = mean(rets.filter((r) => r < 0));
  const payoff = avgWin !== null && avgLoss !== null ? avgWin / -avgLoss : null;
  return { roundTrips: rets.length, avgTrade: mean(rets), avgWin, avgLoss, payoff, breakEvenWinRate: payoff !== null ? 1 / (1 + payoff) : null };
}

/** Buying on the first counting day and holding: the benchmark every rule has to beat. */
export const BUY_AND_HOLD: Rule = { id: "hold", name: "Buy and hold", warmup: 1, target: () => 1 };

/**
 * The look-ahead check: cut the data at each cutoff and confirm the rule makes the same decisions up
 * to the cut. A rule that reads future bars by mistake decides differently. Returns the first mismatch.
 */
export function lookaheadCheck(bars: readonly Bar[], rule: Rule, cutoffs = 3): { ok: true } | { ok: false; at: number } {
  const full: number[] = [];
  const s: Record<string, number> = {};
  for (let i = rule.warmup - 1; i < bars.length; i++) full[i] = rule.target(bars.slice(0, i + 1), s);
  for (let c = 1; c <= cutoffs; c++) {
    const cut = Math.floor((bars.length * c) / (cutoffs + 1));
    const st: Record<string, number> = {};
    const part = bars.slice(0, cut);
    for (let i = rule.warmup - 1; i < cut; i++) {
      if (rule.target(part.slice(0, i + 1), st) !== full[i]) return { ok: false, at: bars[i]!.time };
    }
  }
  return { ok: true };
}

/**
 * Where a rule stands after the last closed bar: its target exposure, replayed from the start of
 * `bars` so rules that remember an entry (stops, holding periods) are in the right state. For live use.
 */
export function targetNow(bars: readonly Bar[], rule: Rule): number | null {
  if (bars.length < rule.warmup) return null;
  const st: Record<string, number> = {};
  let t = 0;
  for (let i = rule.warmup - 1; i < bars.length; i++) t = Math.max(0, Math.min(1, rule.target(bars.slice(0, i + 1), st)));
  return t;
}
