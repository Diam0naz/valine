// Pure chart helpers: where a lab rule changed its target, where a bar replay starts, and how a
// price tick moves the forming bar. No React, no DOM: tested in signals.test.ts.
import type { Bar, Rule } from "../lab/engine.ts";
import type { Candle } from "./types.ts";

export interface RuleChange {
  /** the bar the change fills on (the open after the decision), unix seconds */
  time: number;
  from: number;
  to: number;
}

/**
 * Where a rule's target exposure changed over `bars`, as the lab tests it: decided at a bar's close
 * from closed bars only, filled at the next bar's open. The last bar is still forming, so it decides
 * nothing. Changes smaller than `minStep` (share of the account) are left out.
 */
export function ruleChanges(bars: readonly Bar[], rule: Rule, minStep = 0.05): RuleChange[] {
  const out: RuleChange[] = [];
  const state: Record<string, number> = {};
  let held = 0;
  for (let i = rule.warmup - 1; i < bars.length - 1; i++) {
    if (i < 0) continue;
    const t = Math.max(0, Math.min(1, rule.target(bars.slice(0, i + 1), state)));
    if (Math.abs(t - held) >= minStep) {
      out.push({ time: bars[i + 1]!.time, from: held, to: t });
      held = t;
    }
  }
  return out;
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Bars of context a replay shows before its start point, at least. */
export const MIN_CONTEXT = 30;

/** The bar a replay starts on: the one at or before `time`, keeping some bars to its left and one hidden. */
export function startIndex(bars: readonly { time: number }[], time: number): number {
  if (bars.length === 0) return 0;
  let i = bars.length - 1;
  while (i > 0 && bars[i]!.time > time) i--;
  return Math.max(Math.min(MIN_CONTEXT - 1, bars.length - 1), Math.min(i, bars.length - 2));
}

/** The forming bar after a price tick: a new bar once the old one's time is up. */
export function tickBar(last: Candle, price: number, barSeconds: number, nowSec: number): Candle {
  const open = Math.floor(nowSec / barSeconds) * barSeconds;
  if (open > last.time) return { time: open, open: last.close, high: Math.max(last.close, price), low: Math.min(last.close, price), close: price, volume: 0 };
  return { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) };
}
