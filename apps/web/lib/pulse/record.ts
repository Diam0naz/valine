// Pulse's safety switch, after the winning strategy in the AI trading contest
// (github.com/Revelio-Trading/ai-trading-contest, MIT): keep a paper record of what every signal
// would have made, taken or not, and stop trusting a kind of signal while its recent paper results
// add up to a loss. Edges fade; this notices when one has. Pure: the store and the settler use it.
//
// A signal "up" is scored as buying at its price; "down" as selling (or staying out). The result is
// the move `HORIZON_BARS` bars later on the same timeframe, after a round-trip cost, in basis points.
import { TIMEFRAME_SECONDS, type Timeframe } from "../chart/types.ts";
import type { Signal } from "./signals.ts";

export const HORIZON_BARS = 12;
/** A Jupiter round trip on a liquid token: fees, spread and impact. */
export const RECORD_COST_BPS = 30;
/** Results summed per kind of signal. */
export const LOOKBACK = 20;
/** Fewer settled results than this and the switch doesn't judge yet. */
export const MIN_RESULTS = 10;

export interface PaperSignal {
  id: string;
  /** kind:direction, the unit the switch judges */
  group: string;
  symbol: string;
  timeframe: Timeframe;
  source: "binance" | "onchain";
  mint?: string;
  /** unix seconds of the signal bar, and its price */
  bar: number;
  price: number;
  /** unix seconds when the result can be read */
  due: number;
  /** basis points after costs, once settled */
  result?: number;
}

export const groupOf = (s: Pick<Signal, "kind" | "direction">) => `${s.kind}:${s.direction}`;

export function openPaper(s: Signal, pane: { source: "binance" | "onchain"; mint?: string }): PaperSignal | null {
  const tf = s.timeframe as Timeframe;
  const secs = TIMEFRAME_SECONDS[tf];
  if (!s.direction || !secs || !(s.price > 0)) return null;
  return {
    id: s.key,
    group: groupOf(s),
    symbol: s.symbol,
    timeframe: tf,
    source: pane.source,
    ...(pane.mint && { mint: pane.mint }),
    bar: s.bar,
    price: s.price,
    due: s.bar + secs * (HORIZON_BARS + 1),
  };
}

/** The paper result from candles of the signal's timeframe, or null until the horizon bar has closed. */
export function settle(p: PaperSignal, candles: readonly { time: number; close: number }[]): number | null {
  const at = p.bar + TIMEFRAME_SECONDS[p.timeframe] * HORIZON_BARS;
  const c = candles.find((x) => x.time >= at);
  if (!c || !(c.close > 0)) return null;
  const move = (c.close / p.price - 1) * 10_000;
  const signed = p.group.endsWith(":up") ? move : -move;
  return Math.round(signed - RECORD_COST_BPS);
}

export interface TrackRecord {
  n: number;
  wins: number;
  avgBps: number;
  sumBps: number;
  /** the switch: enough results, and their sum is not above zero */
  paused: boolean;
}

/** Per kind of signal, over its last LOOKBACK settled results (newest last in `settled`). */
export function trackRecords(settled: readonly PaperSignal[]): Record<string, TrackRecord> {
  const by = new Map<string, number[]>();
  for (const p of settled) if (p.result !== undefined) by.set(p.group, [...(by.get(p.group) ?? []), p.result]);
  const out: Record<string, TrackRecord> = {};
  for (const [g, all] of by) {
    const r = all.slice(-LOOKBACK);
    const sum = r.reduce((a, b) => a + b, 0);
    out[g] = { n: r.length, wins: r.filter((x) => x > 0).length, avgBps: Math.round(sum / r.length), sumBps: sum, paused: r.length >= MIN_RESULTS && sum <= 0 };
  }
  return out;
}

/** One line for an alert: how this kind of signal has done lately. */
export function recordLine(t: TrackRecord | undefined): string {
  if (!t) return "no paper record yet";
  if (t.n < MIN_RESULTS) return `paper record ${t.wins}/${t.n} so far`;
  return t.paused ? `paused: lost on paper lately (${t.wins}/${t.n} worked)` : `worked ${t.wins}/${t.n} lately on paper`;
}
