// Pulse, the System 1 layer: fast, always-on reads of every chart on screen. This file is its
// reflexes: pure detectors over candles and drawings that run on every tick in milliseconds, no
// model involved. Each event fires once per bar (by key), so a level hugging price doesn't spam.
import { atr, rsi } from "../chart/indicators.ts";
import type { Candle } from "../chart/types";
import type { Drawing } from "../terminal/model";

export type Severity = "info" | "notice" | "alert";
export type SignalKind = "cross" | "zone" | "volume" | "rsi" | "breakout" | "impulse" | "mev" | "yield" | "risk" | "strategy";

export interface Signal {
  /** Stable per bar: the same condition on the same bar has the same key. */
  key: string;
  kind: SignalKind;
  severity: Severity;
  symbol: string;
  timeframe: string;
  /** unix seconds of the bar it fired on */
  bar: number;
  price: number;
  /** "up" / "down" when the signal has a direction */
  direction?: "up" | "down";
  text: string;
  drawingId?: string;
  drawingAuthor?: "you" | "agent";
}

/** Price of a line drawing at `time`: flat for hlines, along the line for trendlines and rays. */
export function lineValueAt(d: Drawing, time: number): number | null {
  const [a, b] = d.points;
  if (!a) return null;
  if (d.tool === "hline") return a.price;
  if ((d.tool === "trendline" || d.tool === "ray") && b && b.time !== a.time) {
    const t0 = Math.min(a.time, b.time);
    const t1 = Math.max(a.time, b.time);
    // A segment only exists between its anchors; a ray runs on past its second anchor.
    if (d.tool === "trendline" && (time < t0 || time > t1)) return null;
    if (d.tool === "ray" && (b.time > a.time ? time < a.time : time > a.time)) return null;
    return a.price + ((b.price - a.price) * (time - a.time)) / (b.time - a.time);
  }
  return null;
}

function name(d: Drawing): string {
  const who = d.author === "agent" ? "agent's" : "your";
  const what = d.tool === "hline" ? "level" : d.tool === "rect" ? "zone" : d.tool;
  return d.text ? `${who} ${what} "${d.text}"` : `${who} ${what}`;
}

const fmt = (p: number) => (p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(4) : p.toPrecision(4));

/**
 * Everything notable on the latest bar. `prevClose` is the close Pulse saw last time (for crosses
 * mid-bar); without it the previous bar's close is used.
 */
export function detect(
  symbol: string,
  timeframe: string,
  candles: Candle[],
  drawings: Drawing[],
  prevClose?: number,
): Signal[] {
  const n = candles.length;
  if (n < 3) return [];
  const bar = candles[n - 1]!;
  const prev = candles[n - 2]!;
  const from = prevClose ?? prev.close;
  const to = bar.close;
  const out: Signal[] = [];
  const base = { symbol, timeframe, bar: bar.time, price: to };

  // Crossing a drawn line: your levels and trendlines are live triggers.
  for (const d of drawings) {
    if (d.tool === "rect") {
      const [a, b] = d.points;
      if (!a || !b) continue;
      const lo = Math.min(a.price, b.price);
      const hi = Math.max(a.price, b.price);
      const t0 = Math.min(a.time, b.time);
      // Zones extend right from where they start.
      if (bar.time < t0) continue;
      const wasIn = from >= lo && from <= hi;
      const isIn = to >= lo && to <= hi;
      if (wasIn === isIn) continue;
      const dir = isIn ? (from < lo ? "up" : "down") : to > hi ? "up" : "down";
      out.push({
        ...base,
        key: `zone:${d.id}:${bar.time}:${isIn ? "in" : "out"}`,
        kind: "zone",
        severity: isIn ? "notice" : "alert",
        direction: dir,
        text: isIn ? `entered ${name(d)} (${fmt(lo)}–${fmt(hi)})` : `broke ${dir === "up" ? "above" : "below"} ${name(d)}`,
        drawingId: d.id,
        drawingAuthor: d.author,
      });
      continue;
    }
    const level = lineValueAt(d, bar.time);
    if (level === null) continue;
    const up = from < level && to >= level;
    const down = from > level && to <= level;
    if (!up && !down) continue;
    out.push({
      ...base,
      key: `cross:${d.id}:${bar.time}:${up ? "up" : "down"}`,
      kind: "cross",
      severity: "alert",
      direction: up ? "up" : "down",
      text: `crossed ${up ? "above" : "below"} ${name(d)} at ${fmt(level)}`,
      drawingId: d.id,
      drawingAuthor: d.author,
    });
  }

  // Volume: this bar already at 3x the 20-bar average.
  if (n >= 22) {
    const avg = candles.slice(n - 21, n - 1).reduce((s, c) => s + c.volume, 0) / 20;
    if (avg > 0 && bar.volume >= 3 * avg) {
      out.push({
        ...base,
        key: `volume:${bar.time}`,
        kind: "volume",
        severity: "notice",
        direction: bar.close >= bar.open ? "up" : "down",
        text: `volume ${(bar.volume / avg).toFixed(1)}× the 20-bar average`,
      });
    }
  }

  // RSI 14 crossing into overbought / oversold.
  if (n >= 20) {
    const r = rsi(candles, 14, "close");
    const now = r[r.length - 1]?.value;
    const before = r[r.length - 2]?.value;
    if (now !== undefined && before !== undefined) {
      if (before < 70 && now >= 70) out.push({ ...base, key: `rsi:${bar.time}:70`, kind: "rsi", severity: "info", direction: "up", text: `RSI ${now.toFixed(0)}: overbought` });
      if (before > 30 && now <= 30) out.push({ ...base, key: `rsi:${bar.time}:30`, kind: "rsi", severity: "info", direction: "down", text: `RSI ${now.toFixed(0)}: oversold` });
    }
  }

  // Breakout: through the prior 50 bars' high or low.
  if (n >= 52) {
    const window = candles.slice(n - 51, n - 1);
    const hi = Math.max(...window.map((c) => c.high));
    const lo = Math.min(...window.map((c) => c.low));
    if (from <= hi && to > hi) out.push({ ...base, key: `breakout:${bar.time}:up`, kind: "breakout", severity: "alert", direction: "up", text: `broke the 50-bar high ${fmt(hi)}` });
    if (from >= lo && to < lo) out.push({ ...base, key: `breakout:${bar.time}:down`, kind: "breakout", severity: "alert", direction: "down", text: `broke the 50-bar low ${fmt(lo)}` });
  }

  // Impulse: this bar's body is over twice the 14-bar ATR.
  if (n >= 16) {
    const a = atr(candles.slice(0, n - 1), 14);
    const last = a[a.length - 1]?.value;
    const body = Math.abs(bar.close - bar.open);
    if (last && body > 2 * last) {
      const pct = ((bar.close - bar.open) / bar.open) * 100;
      out.push({
        ...base,
        key: `impulse:${bar.time}`,
        kind: "impulse",
        severity: "notice",
        direction: pct >= 0 ? "up" : "down",
        text: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% candle, ${(body / last).toFixed(1)}× ATR`,
      });
    }
  }

  return out;
}
