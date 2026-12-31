// Technical read of a candle series, and the chart studies the chat can draw. Pure: runs in the
// browser (to draw) and on the server (for the chat's analyze_chart tool). Indicator math is the
// attention-fi terminal's (./indicators.ts).
import {
  alma,
  atr,
  bollinger,
  dema,
  donchian,
  ema,
  hma,
  ichimoku,
  kama,
  macd,
  obv,
  psar,
  rsi,
  sma,
  stochastic,
  supertrend,
  tema,
  vwap,
  vwma,
  wma,
  zlema,
  type LinePoint,
} from "./indicators.ts";
import { adx, cci, keltner, mfi, roc, stochRsi, williamsR } from "./indicators-more.ts";
import type { Candle } from "./types";

/* ------------------------------------------------------------- studies */

export const STUDY_GROUPS = ["Averages", "Bands", "Trend", "Momentum", "Volume and volatility"] as const;
export type StudyGroup = (typeof STUDY_GROUPS)[number];

interface StudyInfo {
  name: string;
  group: StudyGroup;
  /** Draws in its own band under the candles (otherwise over the price). */
  osc: boolean;
  /** Default length; undefined when it takes none. */
  period?: number;
  /** One line of what it shows, for the menu and the chat. */
  about: string;
}

export const STUDY_INFO = {
  ema: { name: "EMA", group: "Averages", osc: false, period: 20, about: "Exponential moving average: leans on recent bars." },
  sma: { name: "SMA", group: "Averages", osc: false, period: 50, about: "Simple moving average of closes." },
  wma: { name: "WMA", group: "Averages", osc: false, period: 20, about: "Weighted average: newer bars count more." },
  hma: { name: "HMA", group: "Averages", osc: false, period: 21, about: "Hull average: smooth and quick to turn." },
  dema: { name: "DEMA", group: "Averages", osc: false, period: 20, about: "Double EMA: less lag than an EMA." },
  tema: { name: "TEMA", group: "Averages", osc: false, period: 20, about: "Triple EMA: even less lag." },
  zlema: { name: "ZLEMA", group: "Averages", osc: false, period: 20, about: "Zero-lag EMA." },
  kama: { name: "KAMA", group: "Averages", osc: false, period: 10, about: "Kaufman adaptive average: flat in chop, fast in trends." },
  alma: { name: "ALMA", group: "Averages", osc: false, period: 9, about: "Arnaud Legoux average: smooth with little lag." },
  vwma: { name: "VWMA", group: "Averages", osc: false, period: 20, about: "Volume-weighted average." },
  vwap: { name: "VWAP", group: "Averages", osc: false, about: "Volume-weighted average price over the loaded bars." },
  bollinger: { name: "BB", group: "Bands", osc: false, period: 20, about: "Bollinger bands: average plus and minus 2 standard deviations." },
  keltner: { name: "KC", group: "Bands", osc: false, period: 20, about: "Keltner channel: EMA plus and minus 2 ATR." },
  donchian: { name: "DC", group: "Bands", osc: false, period: 20, about: "Donchian channel: highest high and lowest low." },
  supertrend: { name: "Supertrend", group: "Trend", osc: false, period: 10, about: "Trailing line that flips sides when the trend turns (3 ATR)." },
  psar: { name: "PSAR", group: "Trend", osc: false, about: "Parabolic SAR dots: a trailing stop that speeds up." },
  ichimoku: { name: "Ichimoku", group: "Trend", osc: false, about: "Ichimoku lines and cloud (9, 26, 52)." },
  adx: { name: "ADX", group: "Trend", osc: true, period: 14, about: "Trend strength, with +DI and -DI for its direction." },
  rsi: { name: "RSI", group: "Momentum", osc: true, period: 14, about: "Relative strength, 0 to 100; 70 and 30 marked." },
  macd: { name: "MACD", group: "Momentum", osc: true, about: "MACD 12 26 9 with its histogram." },
  stoch: { name: "Stoch", group: "Momentum", osc: true, period: 14, about: "Stochastic %K and %D; 80 and 20 marked." },
  stochrsi: { name: "StochRSI", group: "Momentum", osc: true, period: 14, about: "Stochastic of RSI: a faster RSI." },
  cci: { name: "CCI", group: "Momentum", osc: true, period: 20, about: "Commodity channel index; ±100 marked." },
  willr: { name: "%R", group: "Momentum", osc: true, period: 14, about: "Williams %R, 0 to -100." },
  roc: { name: "ROC", group: "Momentum", osc: true, period: 12, about: "Rate of change: % move over the period." },
  mfi: { name: "MFI", group: "Volume and volatility", osc: true, period: 14, about: "Money flow index: RSI weighted by volume." },
  obv: { name: "OBV", group: "Volume and volatility", osc: true, about: "On-balance volume: running total of up and down volume." },
  atr: { name: "ATR", group: "Volume and volatility", osc: true, period: 14, about: "Average true range: how far a bar moves." },
} as const satisfies Record<string, StudyInfo>;

export type StudyType = keyof typeof STUDY_INFO;
export const STUDY_TYPES = Object.keys(STUDY_INFO) as StudyType[];

/** An indicator on the chart. Oscillators draw in a band under the candles. */
export interface Study {
  type: StudyType;
  period?: number;
}

const info = (t: StudyType): StudyInfo => STUDY_INFO[t];
export const isOscillator = (t: StudyType) => info(t).osc;
export const defaultPeriod = (t: StudyType): number | undefined => info(t).period;

export function studyLabel(s: Study): string {
  const p = s.period ?? defaultPeriod(s.type);
  if (s.type === "macd") return "MACD 12 26 9";
  if (s.type === "bollinger") return `BB ${p} 2`;
  if (s.type === "keltner") return `KC ${p} 2`;
  if (s.type === "supertrend") return `Supertrend ${p} 3`;
  if (s.type === "ichimoku") return "Ichimoku 9 26 52";
  return p ? `${info(s.type).name} ${p}` : info(s.type).name;
}

export const studyKey = (s: Study) => `${s.type}:${s.period ?? defaultPeriod(s.type) ?? ""}`;

/** Normalises a study from the chat or saved state; null if unusable. */
export function parseStudy(input: unknown): Study | null {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const type = STUDY_TYPES.find((t) => t === o.type);
  if (!type) return null;
  const def = defaultPeriod(type);
  if (def === undefined) return { type };
  const p = Number(o.period);
  const period = Number.isInteger(p) && p >= 2 && p <= 400 ? p : def;
  return { type, period };
}

export interface StudyLine {
  key: string;
  /** Values may be NaN where the line has a gap (Supertrend's inactive side). */
  points: LinePoint[];
  /** histogram: bars; dots: markers only; dashed: a dashed line. Otherwise a solid line. */
  style?: "histogram" | "dots" | "dashed";
  /** Colour by meaning instead of the study's own colour. */
  tone?: "up" | "down" | "accent" | "muted";
}

/** Values one per candle back to points; leading NaNs dropped, later ones kept as gaps. */
function pts(candles: Candle[], values: number[]): LinePoint[] {
  const out: LinePoint[] = [];
  for (let i = 0; i < candles.length; i++) {
    const v = values[i]!;
    if (out.length === 0 && !Number.isFinite(v)) continue;
    out.push({ time: candles[i]!.time, value: v });
  }
  return out;
}

const one = (key: string, points: LinePoint[]) => ({ lines: [{ key, points }] as StudyLine[], refs: [] as number[] });

/** Computes a study's lines from candles. Reference levels (RSI 30/70) come back in `refs`. */
export function computeStudy(s: Study, candles: Candle[]): { lines: StudyLine[]; refs: number[] } {
  const period = s.period ?? defaultPeriod(s.type) ?? 14;
  switch (s.type) {
    case "ema":
      return one("ema", ema(candles, period, "close"));
    case "sma":
      return one("sma", sma(candles, period, "close"));
    case "wma":
      return one("wma", wma(candles, period, "close"));
    case "hma":
      return one("hma", hma(candles, period, "close"));
    case "dema":
      return one("dema", dema(candles, period, "close"));
    case "tema":
      return one("tema", tema(candles, period, "close"));
    case "zlema":
      return one("zlema", zlema(candles, period, "close"));
    case "kama":
      return one("kama", kama(candles, period, 2, 30, "close"));
    case "alma":
      return one("alma", alma(candles, period, 0.85, 6, "close"));
    case "vwma":
      return one("vwma", vwma(candles, period, "close"));
    case "vwap":
      return one("vwap", vwap(candles));
    case "bollinger": {
      const b = bollinger(candles, period, 2, "close");
      return {
        lines: [
          { key: "upper", points: b.upper },
          { key: "basis", points: b.basis, style: "dashed" },
          { key: "lower", points: b.lower },
        ],
        refs: [],
      };
    }
    case "keltner": {
      const k = keltner(candles, period);
      return {
        lines: [
          { key: "upper", points: pts(candles, k.upper) },
          { key: "basis", points: pts(candles, k.basis), style: "dashed" },
          { key: "lower", points: pts(candles, k.lower) },
        ],
        refs: [],
      };
    }
    case "donchian": {
      const d = donchian(candles, period);
      return {
        lines: [
          { key: "upper", points: d.upper },
          { key: "middle", points: d.middle, style: "dashed" },
          { key: "lower", points: d.lower },
        ],
        refs: [],
      };
    }
    case "supertrend": {
      const st = supertrend(candles, period, 3);
      const trim = (p: LinePoint[]) => p.slice(Math.max(0, p.findIndex((x) => Number.isFinite(x.value))));
      return {
        lines: [
          { key: "up", points: trim(st.up), tone: "up" },
          { key: "down", points: trim(st.down), tone: "down" },
        ],
        refs: [],
      };
    }
    case "psar":
      return { lines: [{ key: "psar", points: psar(candles, 0.02, 0.2), style: "dots" }], refs: [] };
    case "ichimoku": {
      const ic = ichimoku(candles, 9, 26, 52, 26);
      return {
        lines: [
          { key: "tenkan", points: ic.tenkan, tone: "accent" },
          { key: "kijun", points: ic.kijun, tone: "down" },
          { key: "senkouA", points: ic.senkouA, tone: "up", style: "dashed" },
          { key: "senkouB", points: ic.senkouB, tone: "down", style: "dashed" },
          { key: "chikou", points: ic.chikou, tone: "muted" },
        ],
        refs: [],
      };
    }
    case "adx": {
      const a = adx(candles, period);
      return {
        lines: [
          { key: "adx", points: pts(candles, a.adx) },
          { key: "plus", points: pts(candles, a.plus), tone: "up" },
          { key: "minus", points: pts(candles, a.minus), tone: "down" },
        ],
        refs: [25],
      };
    }
    case "rsi":
      return { lines: [{ key: "rsi", points: rsi(candles, period, "close") }], refs: [30, 70] };
    case "macd": {
      const m = macd(candles, 12, 26, 9, "close");
      return {
        lines: [
          { key: "histogram", points: m.histogram, style: "histogram" },
          { key: "macd", points: m.macd, tone: "accent" },
          { key: "signal", points: m.signal, tone: "down" },
        ],
        refs: [0],
      };
    }
    case "stoch": {
      const st = stochastic(candles, period, 3, 3);
      return {
        lines: [
          { key: "k", points: st.k },
          { key: "d", points: st.d, tone: "down" },
        ],
        refs: [20, 80],
      };
    }
    case "stochrsi": {
      const st = stochRsi(candles, period);
      return {
        lines: [
          { key: "k", points: pts(candles, st.k) },
          { key: "d", points: pts(candles, st.d), tone: "down" },
        ],
        refs: [20, 80],
      };
    }
    case "cci":
      return { lines: [{ key: "cci", points: pts(candles, cci(candles, period)) }], refs: [-100, 100] };
    case "willr":
      return { lines: [{ key: "willr", points: pts(candles, williamsR(candles, period)) }], refs: [-80, -20] };
    case "roc":
      return { lines: [{ key: "roc", points: pts(candles, roc(candles, period)) }], refs: [0] };
    case "mfi":
      return { lines: [{ key: "mfi", points: pts(candles, mfi(candles, period)) }], refs: [20, 80] };
    case "obv":
      return one("obv", obv(candles));
    case "atr":
      return one("atr", atr(candles, period));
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
