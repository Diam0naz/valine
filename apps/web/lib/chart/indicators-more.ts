// Indicators the attention-fi port (./indicators.ts) doesn't have. Pure: browser and server.
// Each returns one value per candle (NaN while warming up), so callers can line them up by index.
import type { Candle } from "./types";

const NaNs = (n: number) => new Array<number>(n).fill(NaN);

function emaOf(values: number[], period: number): number[] {
  const out = NaNs(values.length);
  let start = 0;
  while (start < values.length && !Number.isFinite(values[start]!)) start++;
  if (values.length - start < period) return out;
  let seed = 0;
  for (let i = start; i < start + period; i++) seed += values[i]!;
  let e = seed / period;
  out[start + period - 1] = e;
  const k = 2 / (period + 1);
  for (let i = start + period; i < values.length; i++) {
    e = values[i]! * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function smaOf(values: number[], period: number): number[] {
  const out = NaNs(values.length);
  for (let i = period - 1; i < values.length; i++) {
    let s = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j]!;
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      s += v;
    }
    if (ok) out[i] = s / period;
  }
  return out;
}

/** Wilder's smoothing, seeded with a plain average. */
function rmaOf(values: number[], period: number): number[] {
  const out = NaNs(values.length);
  let start = 0;
  while (start < values.length && !Number.isFinite(values[start]!)) start++;
  if (values.length - start < period) return out;
  let seed = 0;
  for (let i = start; i < start + period; i++) seed += values[i]!;
  let r = seed / period;
  out[start + period - 1] = r;
  for (let i = start + period; i < values.length; i++) {
    r = (r * (period - 1) + values[i]!) / period;
    out[i] = r;
  }
  return out;
}

function trueRange(candles: Candle[]): number[] {
  return candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const pc = candles[i - 1]!.close;
    return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  });
}

/** Keltner channel: EMA of close, plus and minus a multiple of ATR. */
export function keltner(candles: Candle[], period: number, atrPeriod = 10, mult = 2) {
  const basis = emaOf(candles.map((c) => c.close), period);
  const atr = rmaOf(trueRange(candles), atrPeriod);
  return {
    basis,
    upper: basis.map((b, i) => b + mult * atr[i]!),
    lower: basis.map((b, i) => b - mult * atr[i]!),
  };
}

/** Commodity Channel Index on the typical price. */
export function cci(candles: Candle[], period: number): number[] {
  const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
  const ma = smaOf(tp, period);
  return tp.map((v, i) => {
    const m = ma[i]!;
    if (!Number.isFinite(m)) return NaN;
    let dev = 0;
    for (let j = i - period + 1; j <= i; j++) dev += Math.abs(tp[j]! - m);
    dev /= period;
    return dev === 0 ? 0 : (v - m) / (0.015 * dev);
  });
}

/** Williams %R: where the close sits in the period's range, from 0 (top) to -100 (bottom). */
export function williamsR(candles: Candle[], period: number): number[] {
  return candles.map((c, i) => {
    if (i < period - 1) return NaN;
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hh = Math.max(hh, candles[j]!.high);
      ll = Math.min(ll, candles[j]!.low);
    }
    return hh === ll ? -50 : ((hh - c.close) / (hh - ll)) * -100;
  });
}

/** Money Flow Index: RSI on typical price weighted by volume. */
export function mfi(candles: Candle[], period: number): number[] {
  const tp = candles.map((c) => (c.high + c.low + c.close) / 3);
  return candles.map((_, i) => {
    if (i < period) return NaN;
    let pos = 0;
    let neg = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const flow = tp[j]! * candles[j]!.volume;
      if (tp[j]! > tp[j - 1]!) pos += flow;
      else if (tp[j]! < tp[j - 1]!) neg += flow;
    }
    if (neg === 0) return pos === 0 ? 50 : 100;
    return 100 - 100 / (1 + pos / neg);
  });
}

/** Average Directional Index with its +DI and -DI lines (Wilder). */
export function adx(candles: Candle[], period: number) {
  const n = candles.length;
  const plusDM = NaNs(n);
  const minusDM = NaNs(n);
  for (let i = 1; i < n; i++) {
    const up = candles[i]!.high - candles[i - 1]!.high;
    const down = candles[i - 1]!.low - candles[i]!.low;
    plusDM[i] = up > down && up > 0 ? up : 0;
    minusDM[i] = down > up && down > 0 ? down : 0;
  }
  const tr = trueRange(candles);
  tr[0] = NaN;
  const atr = rmaOf(tr, period);
  const pdm = rmaOf(plusDM, period);
  const mdm = rmaOf(minusDM, period);
  const plus = atr.map((a, i) => (a > 0 ? (100 * pdm[i]!) / a : NaN));
  const minus = atr.map((a, i) => (a > 0 ? (100 * mdm[i]!) / a : NaN));
  const dx = plus.map((p, i) => {
    const m = minus[i]!;
    return Number.isFinite(p) && Number.isFinite(m) && p + m > 0 ? (100 * Math.abs(p - m)) / (p + m) : NaN;
  });
  return { adx: rmaOf(dx, period), plus, minus };
}

/** RSI values, one per candle. */
export function rsiValues(values: number[], period: number): number[] {
  const n = values.length;
  const gains = NaNs(n);
  const losses = NaNs(n);
  for (let i = 1; i < n; i++) {
    const d = values[i]! - values[i - 1]!;
    gains[i] = Math.max(0, d);
    losses[i] = Math.max(0, -d);
  }
  const g = rmaOf(gains, period);
  const l = rmaOf(losses, period);
  return g.map((gv, i) => {
    const lv = l[i]!;
    if (!Number.isFinite(gv) || !Number.isFinite(lv)) return NaN;
    return lv === 0 ? 100 : 100 - 100 / (1 + gv / lv);
  });
}

/** Stochastic RSI: the stochastic of RSI, smoothed into %K and %D (0-100). */
export function stochRsi(candles: Candle[], period: number, stochPeriod = 14, kSmooth = 3, dSmooth = 3) {
  const r = rsiValues(candles.map((c) => c.close), period);
  const raw = r.map((v, i) => {
    if (!Number.isFinite(v) || i < stochPeriod - 1) return NaN;
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - stochPeriod + 1; j <= i; j++) {
      const x = r[j]!;
      if (!Number.isFinite(x)) return NaN;
      hi = Math.max(hi, x);
      lo = Math.min(lo, x);
    }
    return hi === lo ? 50 : ((v - lo) / (hi - lo)) * 100;
  });
  const k = smaOf(raw, kSmooth);
  return { k, d: smaOf(k, dSmooth) };
}

/** Rate of change: % move over the period. */
export function roc(candles: Candle[], period: number): number[] {
  return candles.map((c, i) => {
    if (i < period) return NaN;
    const p = candles[i - period]!.close;
    return p === 0 ? NaN : ((c.close - p) / p) * 100;
  });
}
