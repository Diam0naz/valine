// How the price series is drawn: candle variations and line styles. Pure, so it can be tested.
import type { Candle } from "./types";

export const CHART_STYLES = ["candles", "hollow", "heikin", "bars", "line", "steps", "area", "baseline"] as const;
export type ChartStyle = (typeof CHART_STYLES)[number];

export const STYLE_LABEL: Record<ChartStyle, string> = {
  candles: "Candles",
  hollow: "Hollow candles",
  heikin: "Heikin Ashi",
  bars: "Bars (OHLC)",
  line: "Line",
  steps: "Step line",
  area: "Area",
  baseline: "Baseline",
};

export const STYLE_ABOUT: Record<ChartStyle, string> = {
  candles: "Filled bodies, wicks to the high and low.",
  hollow: "Rising bars hollow, falling bars filled: easier to read long runs.",
  heikin: "Averaged candles that smooth out noise; trends show as runs of one colour.",
  bars: "Open tick left, close tick right.",
  line: "Closes joined by a line.",
  steps: "Closes as steps, so each bar's level is flat.",
  area: "Closes with the area under them shaded.",
  baseline: "Green above, red below the close at the left edge of the view.",
};

/** Styles drawn from open, high, low and close; the rest draw the close only. */
export const isOhlcStyle = (s: ChartStyle) => s === "candles" || s === "hollow" || s === "heikin" || s === "bars";

export const parseChartStyle = (v: unknown): ChartStyle | undefined => CHART_STYLES.find((s) => s === v);

/**
 * Heikin Ashi candles: close is the bar's average, open the midpoint of the previous HA bar.
 * High and low stretch to include both. Volume and time carry over.
 */
export function heikinAshi(candles: Candle[]): Candle[] {
  const out: Candle[] = [];
  let prevOpen = NaN;
  let prevClose = NaN;
  for (const c of candles) {
    const close = (c.open + c.high + c.low + c.close) / 4;
    const open = Number.isFinite(prevOpen) ? (prevOpen + prevClose) / 2 : (c.open + c.close) / 2;
    out.push({ ...c, open, close, high: Math.max(c.high, open, close), low: Math.min(c.low, open, close) });
    prevOpen = open;
    prevClose = close;
  }
  return out;
}

/** The candles a style draws: Heikin Ashi recomputes them, every other style uses them as they are. */
export const styledCandles = (style: ChartStyle, candles: Candle[]): Candle[] => (style === "heikin" ? heikinAshi(candles) : candles);

/**
 * Items from the one at `since` onward (items sorted by time). A redraw sends only these: the bar
 * that was last drawn may have changed, and any after it are new. Everything when `since` is null.
 */
export function tailFrom<T extends { time: number }>(items: T[], since: number | null): T[] {
  if (since === null) return items;
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid]!.time < since) lo = mid + 1;
    else hi = mid;
  }
  return items.slice(lo);
}
