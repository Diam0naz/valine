// Drawdown and closed-trade results from fills: what the drawdown stop and the go-live ladder count.
// Pure, integer money, no clock reads.
import type { Fill } from "./index.ts";
import { valueOf, type Micros, type Price } from "./money.ts";

/** One sell that closed (part of) a position: its P&L against the running average cost. */
export interface Closed {
  at: number;
  mint: string;
  pnl: Micros;
}

/** Book of positions after `fills` (oldest first), with every closing sell's result along the way. */
function replay(fills: readonly Fill[], sinceMs: number) {
  const book = new Map<string, { qty: bigint; cost: bigint; decimals: number }>();
  const closed: Closed[] = [];
  const sorted = [...fills].filter((f) => Number.isFinite(f.at) && f.at >= sinceMs && f.amount > 0n && f.usd >= 0n).sort((a, b) => a.at - b.at);
  for (const f of sorted) {
    const b = book.get(f.mint) ?? { qty: 0n, cost: 0n, decimals: f.decimals };
    if (f.side === "buy") {
      b.qty += f.amount;
      b.cost += f.usd;
    } else if (b.qty > 0n) {
      const sold = f.amount > b.qty ? b.qty : f.amount;
      const cost = (b.cost * sold) / b.qty;
      const proceeds = (f.usd * sold) / f.amount;
      closed.push({ at: f.at, mint: f.mint, pnl: proceeds - cost });
      b.cost -= cost;
      b.qty -= sold;
    }
    // A sell with nothing bought since `sinceMs` closes nothing we know the cost of: ignored.
    book.set(f.mint, b);
  }
  return { book, closed };
}

/** Closing sells since `sinceMs`, oldest first. A win is pnl > 0. */
export function closedTrades(fills: readonly Fill[], sinceMs = 0): Closed[] {
  return replay(fills, sinceMs).closed;
}

export interface Drawdown {
  /** Best account P&L reached since `sinceMs` (realized, at each close), never below zero. */
  peak: Micros;
  /** Realized P&L plus open P&L on what is still held, at `marks`. Unpriced positions count at cost. */
  current: Micros;
  /** peak - current, or zero. What the drawdown stop compares with its limit. */
  drawdown: Micros;
}

/**
 * How far the account is below its best point since `sinceMs` (the last time the user resumed).
 * The peak is the best of: realized P&L after each closing sell, the P&L now, and `peakSeen`, the
 * best P&L the caller has observed before (open gains that were later given back).
 */
export function drawdownOf(fills: readonly Fill[], marks: Readonly<Record<string, Price>>, sinceMs = 0, peakSeen: Micros = 0n): Drawdown {
  const { book, closed } = replay(fills, sinceMs);
  let realized = 0n;
  let peak = peakSeen > 0n ? peakSeen : 0n;
  for (const c of closed) {
    realized += c.pnl;
    if (realized > peak) peak = realized;
  }
  let open = 0n;
  for (const [mint, b] of book) {
    const mark = marks[mint];
    if (b.qty > 0n && mark && mark > 0n) open += valueOf(b.qty, b.decimals, mark) - b.cost;
  }
  const current = realized + open;
  if (current > peak) peak = current;
  return { peak, current, drawdown: peak > current ? peak - current : 0n };
}
