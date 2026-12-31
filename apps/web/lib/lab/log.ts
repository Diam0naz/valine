// The strategy log (added 30 Dec): every idea tested in the Lab, what became of it and why, so the
// user (and the coach) can see what died and stop retrying it. Pure: the verdict comes from the same
// checks the Lab shows, strictest first. Nothing here is advice; it's a record.

import type { HistoryCheck } from "./luck.ts";

export type Fate = "survived" | "unproven" | "died";

export interface Evidence {
  test: "single" | "walkforward";
  /** return a year on the unseen data */
  cagr: number;
  /** beat holding by return per unit of drawdown, and made money */
  beatsHold: boolean;
  trades: number;
  lookaheadOk: boolean;
  /** null when there wasn't enough data to run the luck check */
  luckPass: boolean | null;
  trials: number;
  history: HistoryCheck | null;
  /** walk-forward only */
  windows?: { n: number; beatHold: number };
}

export interface Judged {
  fate: Fate;
  reason: string;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/** What became of an idea: died on the first hard failure, unproven on the first doubt, else survived. */
export function judge(e: Evidence): Judged {
  const where = e.test === "walkforward" ? "the walk-forward test windows" : "the unseen years";
  if (!e.lookaheadOk) return { fate: "died", reason: "It reads data it couldn't have had at the time (look-ahead check failed)." };
  if (e.cagr <= 0) return { fate: "died", reason: `Lost money on ${where} (${pct(e.cagr)} a year).` };
  if (!e.beatsHold) return { fate: "died", reason: `Made money on ${where} but didn't beat simply holding.` };
  if (e.windows && e.windows.beatHold < Math.ceil(e.windows.n / 2)) {
    return { fate: "died", reason: `Beat holding in only ${e.windows.beatHold} of ${e.windows.n} walk-forward windows: a few good stretches carried it.` };
  }
  if (e.trades < 10) return { fate: "unproven", reason: `Only ${e.trades} trades: too few to tell skill from luck.` };
  if (e.luckPass === false) return { fate: "unproven", reason: `Could be luck, with ${e.trials} variants tried on this device.` };
  if (e.luckPass === null) return { fate: "unproven", reason: "Not enough unseen days to run the luck check." };
  if (e.history && !e.history.enough) {
    const need = e.history.yearsNeeded;
    return {
      fate: "unproven",
      reason: need === null ? "No positive Sharpe, so no history would make it meaningful." : `Needs about ${need.toFixed(1)} years of unseen data to trust; the test had ${e.history.yearsTested.toFixed(1)}.`,
    };
  }
  if (e.test === "single") return { fate: "unproven", reason: "Passed one block of unseen years. Run walk-forward to see if it holds up window after window." };
  return { fate: "survived", reason: `Passed walk-forward (beat holding in ${e.windows?.beatHold ?? 0} of ${e.windows?.n ?? 0} windows), the luck check and the history check.` };
}

export interface LogEntry {
  /** one idea: rule, settings and token (lib/lab/luck variantKey without the split) */
  key: string;
  at: number;
  token: string;
  name: string;
  test: Evidence["test"];
  fate: Fate;
  reason: string;
  /** the user's own note: what they expected, what they'll try next */
  note?: string;
}

/** Adds or replaces an entry (newest first), keeping the user's note and at most `max` entries. */
export function addToLog(log: readonly LogEntry[], e: LogEntry, max = 100): LogEntry[] {
  const old = log.find((x) => x.key === e.key);
  return [{ ...e, note: e.note ?? old?.note }, ...log.filter((x) => x.key !== e.key)].slice(0, max);
}

/** The log in a few lines, for the coach: counts, then the latest entries. */
export function logSummary(log: readonly LogEntry[], latest = 12): string {
  if (!log.length) return "The strategy log is empty: no ideas tested yet.";
  const count = (f: Fate) => log.filter((x) => x.fate === f).length;
  const lines = log.slice(0, latest).map((x) => `- ${x.name} on ${x.token} (${x.test === "walkforward" ? "walk-forward" : "single split"}): ${x.fate}. ${x.reason}${x.note ? ` My note: ${x.note}` : ""}`);
  return `Strategy log: ${log.length} ideas, ${count("survived")} survived, ${count("unproven")} unproven, ${count("died")} died.\n${lines.join("\n")}`;
}
