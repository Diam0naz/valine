// A steadier chart (added 31 Dec, Josh's ask: "very jumpy when scrolling or moving and confusing when
// trying to compare tokens"). Pure, so it can be tested without a browser.
//
// 1. Compare from a fixed point. The library's percentage mode measured both tokens from the first bar
//    on screen, so every scroll re-based both lines and they jumped. Now the other token is scaled to
//    this one's price at a fixed anchor bar (the left edge of the view when the comparison started), so
//    the two lines meet there and stay put as you scroll. The axis stays in this token's price, so
//    drawings and levels still line up; the other token's label shows its % change from the anchor.
// 2. A sticky price axis. Autoscale refits the axis to every new set of bars on screen, which makes it
//    twitch on every small pan. Now it only moves when the bars would leave it or fill much less of it.

import type { Candle } from "./types.ts";

export interface PriceRange {
  minValue: number;
  maxValue: number;
}

/** Below this share of the axis height the axis shrinks to fit; above it, it holds still. */
export const SHRINK_BELOW = 0.6;

/**
 * The axis range to show, given the last one shown and what the bars on screen need now: holds still
 * while the bars fit and fill at least SHRINK_BELOW of it, grows just enough when they don't fit,
 * and refits when they've shrunk well inside it.
 */
export function stickyRange(prev: PriceRange | null, next: PriceRange): PriceRange {
  if (!prev || !(next.maxValue > next.minValue)) return next;
  const need = next.maxValue - next.minValue;
  const have = prev.maxValue - prev.minValue;
  if (!(have > 0) || need < have * SHRINK_BELOW) return next;
  const fits = next.minValue >= prev.minValue && next.maxValue <= prev.maxValue;
  if (fits) return prev;
  // grow toward what's needed, keeping the side that still fits
  const grown = { minValue: Math.min(prev.minValue, next.minValue), maxValue: Math.max(prev.maxValue, next.maxValue) };
  // a big jump (a far scroll) refits rather than stretching over both places
  return grown.maxValue - grown.minValue > need / SHRINK_BELOW ? next : grown;
}

export interface Anchor {
  time: number;
  /** this token's close and the other token's close at the anchor bar */
  main: number;
  other: number;
}

/** The first bar at or after `from` that both tokens have, or null. */
export function findAnchor(main: readonly Candle[], other: readonly Candle[], from: number): Anchor | null {
  const byTime = new Map(other.map((c) => [c.time, c.close]));
  for (const c of main) {
    if (c.time < from) continue;
    const o = byTime.get(c.time);
    if (o !== undefined && o > 0 && c.close > 0) return { time: c.time, main: c.close, other: o };
  }
  return null;
}

/** The other token's close in this token's price, so both lines meet at the anchor. */
export const scaled = (close: number, a: Anchor) => (close / a.other) * a.main;

/** % change from the anchor of a value in this token's price (either line). */
export const pctFromAnchor = (value: number, a: Anchor) => (value / a.main - 1) * 100;
