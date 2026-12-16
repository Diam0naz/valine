// Price watchers and trade review: pure functions shared by the browser and the server.
// The cross-detection rule follows the price alerts in the attention-fi trading terminal.

export type Direction = "above" | "below";

/** True once the price has reached the level from the watched side. */
export function crossed(direction: Direction, level: number, price: number): boolean {
  if (!(level > 0) || !(price > 0)) return false;
  return direction === "above" ? price >= level : price <= level;
}

/**
 * Checks a new watch against the live price. A watch that would fire immediately is almost
 * always a mistake (wrong direction, or a typo in the level), so it is refused with a reason.
 */
export function checkWatchLevel(direction: Direction, level: number, price: number): string | null {
  if (!Number.isFinite(level) || level <= 0) return "The level must be a positive price.";
  if (!Number.isFinite(price) || price <= 0) return null; // no live price: can't check, allow it
  if (crossed(direction, level, price)) {
    return `The price (${price}) is already ${direction === "above" ? "at or above" : "at or below"} ${level}, so this would fire right away.`;
  }
  return null;
}

export type Verdict = "held" | "invalidated" | "no_level" | "no_price";

export interface TradeReview {
  /**
   * Percent the trade is right by since entry. Buys gain when the price rises;
   * sells "gain" when it falls (the sale avoided that drop). null without a price.
   */
  pnlPct: number | null;
  verdict: Verdict;
}

/**
 * Grades a trade against its own thesis. `invalidationPrice` is the token price at which the
 * user said the idea is wrong: below it for a buy, above it for a sell. Once a review has seen
 * the level crossed, pass `alreadyInvalidated` so a bounce back doesn't un-invalidate it.
 */
export function reviewTrade(t: {
  side: "buy" | "sell";
  entryPrice: number;
  mark: number | null;
  invalidationPrice?: number | null;
  alreadyInvalidated?: boolean;
}): TradeReview {
  const mark = t.mark !== null && t.mark > 0 ? t.mark : null;
  const pnlPct =
    mark !== null && t.entryPrice > 0
      ? ((t.side === "buy" ? mark - t.entryPrice : t.entryPrice - mark) / t.entryPrice) * 100
      : null;
  if (t.alreadyInvalidated) return { pnlPct, verdict: "invalidated" };
  const level = t.invalidationPrice;
  if (!level || !(level > 0)) return { pnlPct, verdict: "no_level" };
  if (mark === null) return { pnlPct, verdict: "no_price" };
  const broken = crossed(t.side === "buy" ? "below" : "above", level, mark);
  return { pnlPct, verdict: broken ? "invalidated" : "held" };
}
