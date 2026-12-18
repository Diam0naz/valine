// The journal as the risk rails see it: exact fills for today's loss. Pure and shared.
import { dayPnl, priceOf, startOfDay, toUnits, usdToMicros, type DayPnl, type Fill } from "@valine/risk";
import type { JournalEntry } from "./order-types";
import { STABLE_MINTS } from "./portfolio/model.ts";

/**
 * Filled trades of one mode as exact fills. Entries written before integer money carry only
 * display numbers; those are converted from their decimal form, once.
 */
export function fillsOf(journal: readonly JournalEntry[], mode: "paper" | "live"): Fill[] {
  const out: Fill[] = [];
  for (const e of journal) {
    if (e.status !== "filled" || e.mode !== mode) continue;
    const buy = e.side === "buy";
    const token = buy ? e.output : e.input;
    if (STABLE_MINTS.has(token.mint)) continue;
    try {
      const raw = buy ? (e.outRaw ?? toUnits(e.outAmount, token.decimals).toString()) : (e.inRaw ?? toUnits(e.inAmount, token.decimals).toString());
      out.push({
        at: e.at,
        side: e.side,
        mint: token.mint,
        decimals: token.decimals,
        amount: BigInt(raw),
        usd: e.usdMicros ? BigInt(e.usdMicros) : usdToMicros(e.usd),
      });
    } catch {
      /* a malformed old entry: skip it rather than break the rails */
    }
  }
  return out;
}

/**
 * The exact USD size of a fill: the stablecoin side when there is one (its raw units are
 * micro-dollars, 6 decimals), otherwise the quote's priced size.
 */
export function fillUsd(p: { input: { mint: string; decimals: number }; output: { mint: string; decimals: number } }, inRaw: string, outRaw: string, quoted: string): string {
  if (STABLE_MINTS.has(p.input.mint) && p.input.decimals === 6) return inRaw;
  if (STABLE_MINTS.has(p.output.mint) && p.output.decimals === 6) return outRaw;
  return quoted;
}

/** Mints bought today and still worth marking, for the open part of today's loss. */
export function mintsBoughtSince(journal: readonly JournalEntry[], mode: "paper" | "live", since: number): string[] {
  return [...new Set(journal.filter((e) => e.status === "filled" && e.mode === mode && e.side === "buy" && e.at >= since && !STABLE_MINTS.has(e.output.mint)).map((e) => e.output.mint))];
}

/** Today's P&L for the rails, with prices from the price API (converted to integers here). */
export function todayPnl(journal: readonly JournalEntry[], mode: "paper" | "live", prices: Record<string, number>, now: number): DayPnl {
  const marks = Object.fromEntries(Object.entries(prices).filter(([, p]) => p > 0).map(([m, p]) => [m, priceOf(p)]));
  return dayPnl(fillsOf(journal, mode), marks, startOfDay(now, new Date(now).getTimezoneOffset()));
}
