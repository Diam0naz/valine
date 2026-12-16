// Technical read of a candle series, and the chart studies the chat can draw. Pure: runs in the
// browser (to draw) and on the server (for the chat's analyze_chart tool). Indicator math is the
// attention-fi terminal's (./indicators.ts).
import { atr, bollinger, ema, macd, rsi, sma, vwap, type LinePoint } from "./indicators.ts";
import type { Candle } from "./types";

/* ------------------------------------------------------------- studies */

export const STUDY_TYPES = ["ema", "sma", "bollinger", "vwap", "rsi", "macd"] as const;
export type StudyType = (typeof STUDY_TYPES)[number];

/** An indicator on the chart. Oscillators (rsi, macd) draw in a band under the candles. */
export interface Study {
  type: StudyType;
  period?: number;
}

export const isOscillator = (t: StudyType) => t === "rsi" || t === "macd";

const DEFAULT_PERIOD: Record<StudyType, number | undefined> = {
  ema: 20,
  sma: 50,
  bollinger: 20,
  vwap: undefined,
  rsi: 14,
  macd: undefined,
};

export function studyLabel(s: Study): string {
  const p = s.period ?? DEFAULT_PERIOD[s.type];
  if (s.type === "macd") return "MACD 12 26 9";
  if (s.type === "bollinger") return `BB ${p} 2`;
  return p ? `${s.type.toUpperCase()} ${p}` : s.type.toUpperCase();
}

export const studyKey = (s: Study) => `${s.type}:${s.period ?? DEFAULT_PERIOD[s.type] ?? ""}`;

/** Normalises a study from the chat; null if unusable. */
export function parseStudy(input: unknown): Study | null {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const type = STUDY_TYPES.find((t) => t === o.type);
  if (!type) return null;
  const p = Number(o.period);
  const period = Number.isInteger(p) && p >= 2 && p <= 400 ? p : DEFAULT_PERIOD[type];
  return period === undefined ? { type } : { type, period };
}

export interface StudyLine {
  key: string;
  points: LinePoint[];
  /** "histogram" draws bars (MACD histogram); otherwise a line. */
  style?: "histogram";
}

/** Computes a study's lines from candles. Reference levels (RSI 30/70) come back in `refs`. */
export function computeStudy(s: Study, candles: Candle[]): { lines: StudyLine[]; refs: number[] } {
  const period = s.period ?? DEFAULT_PERIOD[s.type] ?? 14;
  switch (s.type) {
    case "ema":
      return { lines: [{ key: "ema", points: ema(candles, period, "close") }], refs: [] };
    case "sma":
      return { lines: [{ key: "sma", points: sma(candles, period, "close") }], refs: [] };
    case "vwap":
      return { lines: [{ key: "vwap", points: vwap(candles) }], refs: [] };
    case "bollinger": {
      const b = bollinger(candles, period, 2, "close");
      return {
        lines: [
          { key: "upper", points: b.upper },
          { key: "basis", points: b.basis },
          { key: "lower", points: b.lower },
        ],
        refs: [],
      };
    }
    case "rsi":
      return { lines: [{ key: "rsi", points: rsi(candles, period, "close") }], refs: [30, 70] };
    case "macd": {
      const m = macd(candles, 12, 26, 9, "close");
      return {
        lines: [
          { key: "histogram", points: m.histogram, style: "histogram" },
          { key: "macd", points: m.macd },
          { key: "signal", points: m.signal },
        ],
        refs: [0],
      };
    }
  }
}

/* ------------------------------------------------------------ analysis */

export interface Level {
  price: number;
  /** How many swing highs/lows formed near this price. */
  touches: number;
  /** Unix seconds of the most recent touch. */
  lastTouch: number;
}

export interface ChartAnalysis {
  candles: number;
  from: number;
  to: number;
  last: number;
  changePct: number;
  rangeHigh: number;
  rangeLow: number;
  trend: "up" | "down" | "sideways";
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  macdHistogram: number | null;
  macdHistogramRising: boolean | null;
  atr14: number | null;
  atrPct: number | null;
  /** Position inside Bollinger(20, 2): 0 = lower band, 1 = upper band. */
  bollingerPctB: number | null;
  /** Last 5 bars' average volume vs the 20 bars before them. */
  volumeRatio: number | null;
  supports: Level[];
  resistances: Level[];
}

const lastValue = (pts: LinePoint[]) => (pts.length > 0 ? pts[pts.length - 1]!.value : null);

/** Round to a sensible number of significant figures for the price's size. */
export function roundPrice(p: number): number {
  if (!Number.isFinite(p) || p === 0) return p;
  const digits = Math.max(0, 5 - Math.floor(Math.log10(Math.abs(p))) - 1); // 5 significant figures
  return Number(p.toFixed(Math.min(digits, 10)));
}

/**
 * Swing highs and lows (a bar's high/low is the extreme of the `k` bars either side), clustered
 * into levels: pivots within `tolerance` of each other merge, weighted by count.
 */
export function findLevels(candles: Candle[], k = 3, tolerance?: number): Level[] {
  const pivots: { price: number; time: number }[] = [];
  for (let i = k; i < candles.length - k; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (candles[j]!.high >= candles[i]!.high) isHigh = false;
      if (candles[j]!.low <= candles[i]!.low) isLow = false;
    }
    if (isHigh) pivots.push({ price: candles[i]!.high, time: candles[i]!.time });
    if (isLow) pivots.push({ price: candles[i]!.low, time: candles[i]!.time });
  }
  const last = candles.length > 0 ? candles[candles.length - 1]!.close : 0;
  const tol = tolerance ?? last * 0.006;
  const levels: Level[] = [];
  for (const p of pivots.sort((a, b) => a.price - b.price)) {
    const near = levels.find((l) => Math.abs(l.price - p.price) <= tol);
    if (near) {
      near.price = (near.price * near.touches + p.price) / (near.touches + 1);
      near.touches += 1;
      near.lastTouch = Math.max(near.lastTouch, p.time);
    } else {
      levels.push({ price: p.price, touches: 1, lastTouch: p.time });
    }
  }
  return levels;
}

export function analyzeCandles(candles: Candle[]): ChartAnalysis {
  if (candles.length < 30) throw new Error(`Need at least 30 candles to analyse, got ${candles.length}.`);
  const first = candles[0]!;
  const lastBar = candles[candles.length - 1]!;
  const last = lastBar.close;
  let rangeHigh = -Infinity;
  let rangeLow = Infinity;
  for (const c of candles) {
    rangeHigh = Math.max(rangeHigh, c.high);
    rangeLow = Math.min(rangeLow, c.low);
  }

  const e20 = lastValue(ema(candles, 20, "close"));
  const e50 = lastValue(ema(candles, 50, "close"));
  const e200 = lastValue(ema(candles, 200, "close"));
  const trend: ChartAnalysis["trend"] =
    e20 !== null && e50 !== null && last > e50 && e20 > e50
      ? "up"
      : e20 !== null && e50 !== null && last < e50 && e20 < e50
        ? "down"
        : "sideways";

  const m = macd(candles, 12, 26, 9, "close").histogram;
  const hist = lastValue(m);
  const prevHist = m.length > 1 ? m[m.length - 2]!.value : null;
  const a = lastValue(atr(candles, 14));
  const b = bollinger(candles, 20, 2, "close");
  const up = lastValue(b.upper);
  const lo = lastValue(b.lower);

  let volumeRatio: number | null = null;
  if (candles.length >= 25) {
    const recent = candles.slice(-5).reduce((s, c) => s + c.volume, 0) / 5;
    const before = candles.slice(-25, -5).reduce((s, c) => s + c.volume, 0) / 20;
    volumeRatio = before > 0 ? recent / before : null;
  }

  const levels = findLevels(candles, 3, a !== null ? a * 0.5 : undefined);
  const rank = (l: Level) => l.touches * 10 + l.lastTouch / 1e9; // more touches first, then more recent
  const supports = levels
    .filter((l) => l.price < last)
    .sort((x, y) => rank(y) - rank(x))
    .slice(0, 3)
    .sort((x, y) => y.price - x.price);
  const resistances = levels
    .filter((l) => l.price > last)
    .sort((x, y) => rank(y) - rank(x))
    .slice(0, 3)
    .sort((x, y) => x.price - y.price);

  const r = (v: number | null) => (v === null ? null : roundPrice(v));
  return {
    candles: candles.length,
    from: first.time,
    to: lastBar.time,
    last,
    changePct: Number((((last - first.open) / first.open) * 100).toFixed(2)),
    rangeHigh,
    rangeLow,
    trend,
    ema20: r(e20),
    ema50: r(e50),
    ema200: candles.length >= 200 ? r(e200) : null,
    rsi14: (() => {
      const v = lastValue(rsi(candles, 14, "close"));
      return v === null ? null : Number(v.toFixed(1));
    })(),
    macdHistogram: hist === null ? null : roundPrice(hist),
    macdHistogramRising: hist !== null && prevHist !== null ? hist > prevHist : null,
    atr14: r(a),
    atrPct: a !== null ? Number(((a / last) * 100).toFixed(2)) : null,
    bollingerPctB: up !== null && lo !== null && up > lo ? Number(((last - lo) / (up - lo)).toFixed(2)) : null,
    volumeRatio: volumeRatio === null ? null : Number(volumeRatio.toFixed(2)),
    supports: supports.map((l) => ({ ...l, price: roundPrice(l.price) })),
    resistances: resistances.map((l) => ({ ...l, price: roundPrice(l.price) })),
  };
}
