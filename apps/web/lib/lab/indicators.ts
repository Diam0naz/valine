// Indicators for lab rules: each one reads only the bars it needs from the end of the series, so a
// backtest that asks every bar stays fast (the chart's indicators compute whole series instead).
// All take closed bars, oldest first, and return the value at the last bar, or null without
// enough history. Pure.
import type { Bar } from "./engine.ts";

const closes = (b: readonly Bar[], n: number) => b.slice(-n).map((x) => x.close);

export function sma(b: readonly Bar[], n: number): number | null {
  if (b.length < n || n < 1) return null;
  let s = 0;
  for (let i = b.length - n; i < b.length; i++) s += b[i]!.close;
  return s / n;
}

/** EMA from the last 4n bars, seeded with their first close: within a hair of the full-series value. */
export function ema(b: readonly Bar[], n: number): number | null {
  if (b.length < n || n < 1) return null;
  const xs = closes(b, Math.min(b.length, n * 4));
  const k = 2 / (n + 1);
  let e = xs[0]!;
  for (let i = 1; i < xs.length; i++) e = xs[i]! * k + e * (1 - k);
  return e;
}

/** Wilder's RSI over the last 4n+1 bars. */
export function rsi(b: readonly Bar[], n: number): number | null {
  if (b.length < n + 1 || n < 1) return null;
  const xs = closes(b, Math.min(b.length, n * 4 + 1));
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = xs[i]! - xs[i - 1]!;
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  for (let i = n + 1; i < xs.length; i++) {
    const d = xs[i]! - xs[i - 1]!;
    gain = (gain * (n - 1) + Math.max(0, d)) / n;
    loss = (loss * (n - 1) + Math.max(0, -d)) / n;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

/** Highest high of the `n` bars before the last one (so a close can break it). */
export function priorHigh(b: readonly Bar[], n: number): number | null {
  if (b.length < n + 1) return null;
  let h = -Infinity;
  for (let i = b.length - 1 - n; i < b.length - 1; i++) h = Math.max(h, b[i]!.high);
  return h;
}

/** Lowest low of the `n` bars before the last one. */
export function priorLow(b: readonly Bar[], n: number): number | null {
  if (b.length < n + 1) return null;
  let l = Infinity;
  for (let i = b.length - 1 - n; i < b.length - 1; i++) l = Math.min(l, b[i]!.low);
  return l;
}

export function stdev(b: readonly Bar[], n: number): number | null {
  const m = sma(b, n);
  if (m === null) return null;
  let v = 0;
  for (let i = b.length - n; i < b.length; i++) v += (b[i]!.close - m) ** 2;
  return Math.sqrt(v / n);
}

export function bollinger(b: readonly Bar[], n: number, k: number): { mid: number; upper: number; lower: number } | null {
  const m = sma(b, n);
  const s = stdev(b, n);
  return m === null || s === null ? null : { mid: m, upper: m + k * s, lower: m - k * s };
}

export function atr(b: readonly Bar[], n: number): number | null {
  if (b.length < n + 1) return null;
  let s = 0;
  for (let i = b.length - n; i < b.length; i++) {
    const x = b[i]!;
    const prev = b[i - 1]!.close;
    s += Math.max(x.high - x.low, Math.abs(x.high - prev), Math.abs(x.low - prev));
  }
  return s / n;
}

/** Return over the last n bars, decimal. */
export function change(b: readonly Bar[], n: number): number | null {
  if (b.length < n + 1) return null;
  const then = b[b.length - 1 - n]!.close;
  return then > 0 ? b[b.length - 1]!.close / then - 1 : null;
}

/** MACD line and signal (12/26/9 by default): one pass of EMAs over a bounded tail of bars. */
export function macd(b: readonly Bar[], fast = 12, slow = 26, signal = 9): { line: number; signal: number } | null {
  if (b.length < slow + signal) return null;
  const xs = closes(b, Math.min(b.length, slow * 4 + signal * 4));
  const kf = 2 / (fast + 1);
  const ks = 2 / (slow + 1);
  const kg = 2 / (signal + 1);
  let f = xs[0]!;
  let s = xs[0]!;
  let sig: number | null = null;
  let line = 0;
  for (let i = 1; i < xs.length; i++) {
    f = xs[i]! * kf + f * (1 - kf);
    s = xs[i]! * ks + s * (1 - ks);
    if (i < slow) continue; // let the slow EMA settle before the line counts
    line = f - s;
    sig = sig === null ? line : line * kg + sig * (1 - kg);
  }
  return sig === null ? null : { line, signal: sig };
}

/** Daily volatility (standard deviation of daily returns) over n bars, annualised for 365-day crypto. */
export function volatility(b: readonly Bar[], n: number): number | null {
  if (b.length < n + 1) return null;
  const r: number[] = [];
  for (let i = b.length - n; i < b.length; i++) r.push(Math.log(b[i]!.close / b[i - 1]!.close));
  const m = r.reduce((a, x) => a + x, 0) / n;
  const v = r.reduce((a, x) => a + (x - m) ** 2, 0) / n;
  return Math.sqrt(v) * Math.sqrt(365);
}

/** Internal bar strength: where the close sits in the day's range, 0 = at the low, 1 = at the high. */
export const ibs = (x: Bar) => (x.high > x.low ? (x.close - x.low) / (x.high - x.low) : 0.5);
