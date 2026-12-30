// Walk-forward testing (added 30 Dec): instead of one block of unseen years, which one lucky stretch
// can pass, the rule is tuned on a stretch of history, tested on the stretch right after it that it
// has never seen, then the window rolls forward and it happens again, to the end of the data. Only
// the test stretches count, chained into one out-of-sample account. Pure, like the engine.
//
// "Tuning" here picks the best of a few settings of the rule (the robustness sweep's values) by
// return per unit of drawdown on the tuning stretch. A rule with no setting to tune is simply
// tested window by window. Each test stretch starts flat, in cash, and pays its own way in.

import { metricsOf, run, type Bar, type Costs, type Metrics, type Rule, type RunResult } from "./engine.ts";

const DAY = 86_400;

export interface WindowPlan {
  trainFrom: number;
  testFrom: number;
  /** inclusive */
  testTo: number;
}

export interface WindowSizes {
  trainDays: number;
  testDays: number;
}

/** Window sizes to try, longest first: 2 years / 6 months, then 1 year / 3 months, then 6 / 2 months. */
export const SIZES: WindowSizes[] = [
  { trainDays: 730, testDays: 182 },
  { trainDays: 365, testDays: 91 },
  { trainDays: 180, testDays: 60 },
];

/** The fewest test windows worth calling walk-forward. */
export const MIN_WINDOWS = 3;

/**
 * Consecutive tune/test windows over `bars` from `first` (unix s, the first bar that may count):
 * each test stretch follows its tuning stretch, and the next window starts one test stretch later.
 * The last test stretch may be shorter, but not under half a stretch.
 */
export function windowPlan(bars: readonly Bar[], first: number, sizes: WindowSizes): WindowPlan[] {
  if (!bars.length) return [];
  const last = bars[bars.length - 1]!.time;
  const out: WindowPlan[] = [];
  for (let trainFrom = first; ; trainFrom += sizes.testDays * DAY) {
    const testFrom = trainFrom + sizes.trainDays * DAY;
    if (last - testFrom < (sizes.testDays * DAY) / 2) break;
    out.push({ trainFrom, testFrom, testTo: Math.min(last, testFrom + sizes.testDays * DAY - 1) });
  }
  return out;
}

/** The longest window sizes that give at least MIN_WINDOWS test stretches, or null. */
export function pickSizes(bars: readonly Bar[], first: number): WindowSizes | null {
  return SIZES.find((s) => windowPlan(bars, first, s).length >= MIN_WINDOWS) ?? null;
}

export interface WindowResult extends WindowPlan {
  /** index into the candidates, and its name */
  chosen: number;
  chosenName: string;
  /** the chosen setting's score on its tuning stretch */
  trainCalmar: number | null;
  test: Metrics;
  hold: Metrics;
}

export interface WalkForward {
  sizes: WindowSizes;
  windows: WindowResult[];
  /** the test stretches chained into one account, and holding over the same days */
  equity: RunResult["equity"];
  metrics: Metrics;
  holdEquity: RunResult["equity"];
  holdMetrics: Metrics;
  /** test windows that made money, and that beat holding by return per unit of drawdown */
  madeMoney: number;
  beatHold: number;
  /** distinct settings chosen across windows: many means the best setting keeps moving */
  settingsChosen: number;
}

const score = (m: Metrics) => (m.calmar === null ? (m.cagr > 0 ? Infinity : m.cagr) : m.calmar);

/** True when `a` beats `b` by return per unit of drawdown, and made money. */
export function beats(a: Metrics, b: Metrics): boolean {
  if (a.cagr <= 0) return false;
  const sa = a.calmar ?? Infinity;
  const sb = b.calmar ?? (b.cagr > 0 ? Infinity : -Infinity);
  return sa > sb;
}

export interface WalkOptions {
  costs?: Costs;
  safetySwitch?: { lookback: number };
  startValue?: number;
}

/**
 * Walk-forward test of `candidates` (settings of one rule; one candidate means nothing to tune)
 * against `hold`, over the windows `plan` gives.
 */
export function walkForward(bars: readonly Bar[], candidates: readonly Rule[], hold: Rule, plan: WindowPlan[], sizes: WindowSizes, opt: WalkOptions = {}): WalkForward {
  if (!candidates.length) throw new Error("No rule to test.");
  const start = opt.startValue ?? 10_000;
  const base = { costs: opt.costs, safetySwitch: opt.safetySwitch };
  const windows: WindowResult[] = [];
  const equity: RunResult["equity"] = [];
  const holdEquity: RunResult["equity"] = [];
  const trips: RunResult["roundTrips"] = [];
  let value = start;
  let holdValue = start;
  let trades = 0;
  let holdTrades = 0;
  let costs = 0;
  let holdCosts = 0;
  let invested = 0;
  let holdInvested = 0;

  for (const w of plan) {
    let chosen = 0;
    let trainCalmar: number | null = null;
    if (candidates.length > 1) {
      let best = -Infinity;
      candidates.forEach((c, i) => {
        const m = run(bars, c, { ...base, from: w.trainFrom, to: w.testFrom - 1 }).metrics;
        const sc = score(m);
        if (sc > best) {
          best = sc;
          chosen = i;
          trainCalmar = m.calmar;
        }
      });
    }
    const t = run(bars, candidates[chosen]!, { ...base, from: w.testFrom, to: w.testTo, startValue: value });
    const h = run(bars, hold, { costs: opt.costs, from: w.testFrom, to: w.testTo, startValue: holdValue });
    equity.push(...t.equity);
    holdEquity.push(...h.equity);
    trips.push(...t.roundTrips);
    trades += t.metrics.trades;
    holdTrades += h.metrics.trades;
    costs += t.metrics.costsPaid;
    holdCosts += h.metrics.costsPaid;
    invested += Math.round(t.metrics.exposure * t.equity.length);
    holdInvested += Math.round(h.metrics.exposure * h.equity.length);
    value = t.metrics.endValue;
    holdValue = h.metrics.endValue;
    windows.push({ ...w, chosen, chosenName: candidates[chosen]!.name, trainCalmar, test: t.metrics, hold: h.metrics });
  }

  const holdTrips = holdEquity.length ? [{ entry: start, exit: holdValue, ret: holdValue / start - 1 }] : [];
  return {
    sizes,
    windows,
    equity,
    metrics: metricsOf(equity, start, trades, trips, costs, invested),
    holdEquity,
    holdMetrics: metricsOf(holdEquity, start, holdTrades, holdTrips, holdCosts, holdInvested),
    madeMoney: windows.filter((w) => w.test.cagr > 0).length,
    beatHold: windows.filter((w) => beats(w.test, w.hold)).length,
    settingsChosen: new Set(windows.map((w) => w.chosen)).size,
  };
}

/** One plain sentence on a walk-forward result. */
export function walkVerdict(wf: WalkForward): string {
  const n = wf.windows.length;
  const m = wf.metrics;
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  if (m.cagr <= 0) return `Lost money across the ${n} test windows it never saw (${pct(m.cagr)} a year). It doesn't survive walk-forward.`;
  if (!beats(m, wf.holdMetrics)) return `Made money across the ${n} test windows (${pct(m.cagr)} a year) but did not beat simply holding by return per unit of drawdown.`;
  if (wf.beatHold < Math.ceil(n / 2)) return `Beat holding overall, but in only ${wf.beatHold} of ${n} windows: a few good stretches carried it.`;
  return `Beat holding in ${wf.beatHold} of ${n} test windows it never saw, and overall (Calmar ${m.calmar?.toFixed(2) ?? "n/a"} vs ${wf.holdMetrics.calmar?.toFixed(2) ?? "n/a"}).`;
}
