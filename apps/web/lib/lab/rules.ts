// The lab's rule library. Every rule is spot and long-only (Valine v1): it says how much of the account
// to hold, 0..100%, from closed daily bars. Pure: the server backtests these, the browser runs them live.
//
// To add a rule: add one entry to PRESETS (id, group, name, what it does, its settings with ranges and
// defaults, which setting the robustness check sweeps, and `build`). Nothing else needs to change.
// Custom rules are data (CustomSpec), never code, so the server never runs anything a user typed.
//
// Two presets come from the AI trading contest (github.com/Revelio-Trading/ai-trading-contest, MIT):
// Grok's three averages and Gemini's buy-the-weak-close, adapted to spot with no leverage.
import { BUY_AND_HOLD, type Bar, type Rule } from "./engine.ts";
import { atr, bollinger, change, ema, ibs, macd, priorHigh, priorLow, rsi, sma, volatility } from "./indicators.ts";

export { ibs };

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  /** shown after the value: "days", "%", … */
  unit?: string;
}

export type Group = "Benchmark" | "Trend" | "Breakout" | "Momentum" | "Mean reversion";

export interface Preset {
  id: string;
  group: Group;
  name: string;
  /** one or two plain sentences: when it buys, when it sells */
  about: string;
  /** where it comes from, when it isn't textbook */
  source?: string;
  params: ParamSpec[];
  /** the setting the robustness check varies */
  sweep?: string;
  build: (p: Record<string, number>) => Rule;
}

/* ------------------------------------------------------------ presets */

const AVG = [50, 150, 200] as const;

/** How many of the three averages the last close is above: 0..3. */
export function threeAverageSteps(bars: readonly Bar[], windows: readonly number[] = AVG): number {
  const last = bars[bars.length - 1]!.close;
  return windows.filter((w) => {
    const m = sma(bars, w);
    return m !== null && last > m;
  }).length;
}

export function threeAverageLevels(bars: readonly Bar[]): Record<(typeof AVG)[number], number | null> {
  return { 50: sma(bars, 50), 150: sma(bars, 150), 200: sma(bars, 200) };
}

/** A position that's entered on one condition and left on another, remembering its entry. */
function entryExit(
  id: string,
  name: string,
  warmup: number,
  enter: (b: readonly Bar[]) => boolean,
  leave: (b: readonly Bar[], st: Record<string, number>) => boolean,
  size = 1,
): Rule {
  return {
    id,
    name,
    warmup,
    target: (b, st) => {
      const close = b[b.length - 1]!.close;
      if (st.held) {
        st.days = (st.days ?? 0) + 1;
        if (leave(b, st)) {
          st.held = 0;
          return 0;
        }
        return size;
      }
      if (enter(b)) {
        st.held = 1;
        st.days = 0;
        st.entry = close;
        st.atr = atr(b, 20) ?? 0;
        return size;
      }
      return 0;
    },
  };
}

export const PRESETS: Preset[] = [
  {
    id: "hold",
    group: "Benchmark",
    name: "Buy and hold",
    about: "Buys on the first day and never sells. Every other rule has to beat this, or it isn't worth the trades.",
    params: [],
    build: () => BUY_AND_HOLD,
  },
  {
    id: "trend_sma",
    group: "Trend",
    name: "Above the long average",
    about: "Holds while the close is above its N-day average; sells to stablecoins when it closes below.",
    params: [{ key: "n", label: "Average", min: 20, max: 300, step: 10, default: 200, unit: "days" }],
    sweep: "n",
    build: (p) => ({ id: "trend_sma", name: `Above the ${p.n}-day average`, warmup: p.n!, target: (b) => (b[b.length - 1]!.close > sma(b, p.n!)! ? 1 : 0) }),
  },
  {
    id: "three_averages",
    group: "Trend",
    name: "Three averages",
    about: "A third of the budget for each of three averages the close is above: 0, 33, 67 or 100% in. Steps out gradually instead of all at once.",
    source: "Grok, AI trading contest",
    params: [
      { key: "a", label: "Fast", min: 10, max: 100, step: 5, default: 50, unit: "days" },
      { key: "b", label: "Middle", min: 50, max: 250, step: 10, default: 150, unit: "days" },
      { key: "c", label: "Slow", min: 100, max: 300, step: 10, default: 200, unit: "days" },
    ],
    sweep: "a",
    build: (p) => {
      const w = [p.a!, p.b!, p.c!];
      return { id: "three_averages", name: `Three averages (${w.join("/")})`, warmup: Math.max(...w), target: (b) => threeAverageSteps(b, w) / 3 };
    },
  },
  {
    id: "ma_cross",
    group: "Trend",
    name: "Fast average above slow",
    about: "Holds while the fast moving average is above the slow one (the golden cross); out when it drops below.",
    params: [
      { key: "fast", label: "Fast", min: 5, max: 100, step: 5, default: 50, unit: "days" },
      { key: "slow", label: "Slow", min: 20, max: 300, step: 10, default: 200, unit: "days" },
    ],
    sweep: "fast",
    build: (p) => ({
      id: "ma_cross",
      name: `${p.fast}-day above ${p.slow}-day average`,
      warmup: Math.max(p.fast!, p.slow!),
      target: (b) => (sma(b, p.fast!)! > sma(b, p.slow!)! ? 1 : 0),
    }),
  },
  {
    id: "vol_target",
    group: "Trend",
    name: "Trend, sized by volatility",
    about: "Above the average it holds a share that shrinks when prices swing harder: target volatility ÷ recent volatility, never above 100%.",
    params: [
      { key: "n", label: "Average", min: 20, max: 300, step: 10, default: 100, unit: "days" },
      { key: "target", label: "Target volatility", min: 10, max: 150, step: 5, default: 50, unit: "% a year" },
    ],
    sweep: "target",
    build: (p) => ({
      id: "vol_target",
      name: `Above the ${p.n}-day average, ${p.target}% volatility target`,
      warmup: Math.max(p.n!, 21),
      target: (b) => {
        if (b[b.length - 1]!.close <= sma(b, p.n!)!) return 0;
        const v = volatility(b, 20);
        return v && v > 0 ? Math.min(1, p.target! / 100 / v) : 1;
      },
    }),
  },
  {
    id: "donchian",
    group: "Breakout",
    name: "Channel breakout",
    about: "Buys when the close breaks above the highest high of the last N days; sells when it breaks below the lowest low of the last M days.",
    source: "the Turtle traders' rule",
    params: [
      { key: "entry", label: "Breakout", min: 5, max: 120, step: 5, default: 20, unit: "days" },
      { key: "exit", label: "Exit", min: 5, max: 60, step: 5, default: 10, unit: "days" },
    ],
    sweep: "entry",
    build: (p) =>
      entryExit(
        "donchian",
        `${p.entry}-day breakout, ${p.exit}-day exit`,
        Math.max(p.entry!, p.exit!) + 1,
        (b) => b[b.length - 1]!.close > priorHigh(b, p.entry!)!,
        (b) => b[b.length - 1]!.close < priorLow(b, p.exit!)!,
      ),
  },
  {
    id: "momentum",
    group: "Momentum",
    name: "Positive momentum",
    about: "Holds while the price is higher than N days ago by more than a threshold; out otherwise.",
    params: [
      { key: "n", label: "Lookback", min: 10, max: 365, step: 10, default: 90, unit: "days" },
      { key: "min", label: "Above", min: -20, max: 50, step: 1, default: 0, unit: "%" },
    ],
    sweep: "n",
    build: (p) => ({ id: "momentum", name: `${p.n}-day return above ${p.min}%`, warmup: p.n! + 1, target: (b) => (change(b, p.n!)! > p.min! / 100 ? 1 : 0) }),
  },
  {
    id: "macd",
    group: "Momentum",
    name: "MACD above its signal",
    about: "Holds while the MACD line (fast EMA minus slow EMA) is above its signal line.",
    params: [
      { key: "fast", label: "Fast", min: 3, max: 30, step: 1, default: 12, unit: "days" },
      { key: "slow", label: "Slow", min: 10, max: 60, step: 1, default: 26, unit: "days" },
      { key: "signal", label: "Signal", min: 3, max: 20, step: 1, default: 9, unit: "days" },
    ],
    sweep: "slow",
    build: (p) => ({
      id: "macd",
      name: `MACD ${p.fast}/${p.slow}/${p.signal} above signal`,
      warmup: p.slow! + p.signal!,
      target: (b) => {
        const m = macd(b, p.fast, p.slow, p.signal);
        return m && m.line > m.signal ? 1 : 0;
      },
    }),
  },
  {
    id: "weak_close",
    group: "Mean reversion",
    name: "Buy the weak close",
    about: "Buys when a day closes near its low; sells when a day closes in its upper half, after a few days, or at a stop of k × the 20-day ATR.",
    source: "Gemini, AI trading contest",
    params: [
      { key: "entry", label: "Close in bottom", min: 5, max: 40, step: 5, default: 20, unit: "% of range" },
      { key: "exit", label: "Sell above", min: 30, max: 90, step: 5, default: 50, unit: "% of range" },
      { key: "days", label: "Max hold", min: 1, max: 10, step: 1, default: 2, unit: "days" },
      { key: "stop", label: "Stop", min: 1, max: 5, step: 0.5, default: 2.5, unit: "× ATR" },
    ],
    sweep: "entry",
    build: (p) =>
      entryExit(
        "weak_close",
        `Weak close (bottom ${p.entry}%, out within ${p.days} days)`,
        21,
        (b) => ibs(b[b.length - 1]!) <= p.entry! / 100,
        (b, st) => {
          const x = b[b.length - 1]!;
          return ibs(x) >= p.exit! / 100 || st.days! >= p.days! || x.close <= st.entry! - p.stop! * st.atr!;
        },
      ),
  },
  {
    id: "rsi_dip",
    group: "Mean reversion",
    name: "RSI dip in an uptrend",
    about: "In an uptrend (close above its long average), buys when a short RSI is deeply oversold; sells when RSI recovers.",
    source: "after Larry Connors' 2-period RSI",
    params: [
      { key: "n", label: "RSI period", min: 2, max: 14, step: 1, default: 2, unit: "days" },
      { key: "entry", label: "Buy below", min: 1, max: 40, step: 1, default: 10 },
      { key: "exit", label: "Sell above", min: 40, max: 95, step: 5, default: 70 },
      { key: "trend", label: "Trend filter (0 = off)", min: 0, max: 300, step: 10, default: 200, unit: "days" },
    ],
    sweep: "entry",
    build: (p) =>
      entryExit(
        "rsi_dip",
        `RSI(${p.n}) below ${p.entry}${p.trend ? ` above the ${p.trend}-day average` : ""}`,
        Math.max(p.trend!, p.n! * 4 + 1),
        (b) => rsi(b, p.n!)! < p.entry! && (!p.trend || b[b.length - 1]!.close > sma(b, p.trend)!),
        (b) => rsi(b, p.n!)! > p.exit!,
      ),
  },
  {
    id: "bollinger",
    group: "Mean reversion",
    name: "Back from the lower band",
    about: "Buys when the close drops below the lower Bollinger band (k standard deviations under the average); sells back at the average.",
    params: [
      { key: "n", label: "Average", min: 10, max: 60, step: 5, default: 20, unit: "days" },
      { key: "k", label: "Width", min: 1, max: 3.5, step: 0.25, default: 2, unit: "std dev" },
    ],
    sweep: "k",
    build: (p) =>
      entryExit(
        "bollinger",
        `Below the ${p.n}-day, ${p.k}σ lower band`,
        p.n!,
        (b) => b[b.length - 1]!.close < bollinger(b, p.n!, p.k!)!.lower,
        (b) => b[b.length - 1]!.close >= bollinger(b, p.n!, p.k!)!.mid,
      ),
  },
];

export const presetById = (id: string) => PRESETS.find((p) => p.id === id);

/** A preset's settings with defaults filled in and every value clamped to its range. */
export function presetParams(preset: Preset, given: Record<string, unknown> = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of preset.params) {
    const v = Number(given[s.key]);
    out[s.key] = Number.isFinite(v) ? Math.min(s.max, Math.max(s.min, Math.round(v / s.step) * s.step)) : s.default;
  }
  return out;
}

/** The values the robustness check tries: up to seven steps around the setting, inside its range. */
export function sweepValues(preset: Preset, base: Record<string, number>): number[] {
  const s = preset.params.find((x) => x.key === preset.sweep);
  if (!s) return [];
  const span = (s.max - s.min) / 6;
  const step = Math.max(s.step, Math.round(span / 2 / s.step) * s.step);
  const center = base[s.key]!;
  const vals = new Set<number>();
  for (let i = -3; i <= 3; i++) {
    const v = Math.round((center + i * step) / s.step) * s.step;
    if (v >= s.min && v <= s.max) vals.add(Number(v.toFixed(4)));
  }
  return [...vals].sort((a, b) => a - b);
}

/* ------------------------------------------------------- custom rules */

/** Blocks a custom rule is built from. Each reads the last closed bar. */
export type Cond =
  | { type: "above_ma" | "below_ma"; ma: "sma" | "ema"; n: number }
  | { type: "fast_above_slow" | "fast_below_slow"; fast: number; slow: number }
  | { type: "rsi_below" | "rsi_above"; n: number; level: number }
  | { type: "new_high" | "new_low"; n: number }
  | { type: "change_above" | "change_below"; n: number; pct: number }
  | { type: "ibs_below" | "ibs_above"; level: number }
  | { type: "below_lower_band" | "above_upper_band" | "above_mid_band"; n: number; k: number };

export interface CustomSpec {
  name: string;
  /** all must hold to buy */
  entry: Cond[];
  /** any one sells */
  exit: Cond[];
  stopPct?: number;
  takePct?: number;
  maxDays?: number;
  /** share of the budget while in, 1..100 */
  sizePct: number;
}

/** The blocks, for the builder UI: label, settings with ranges. */
export const CONDITIONS: { type: Cond["type"]; label: string; params: ParamSpec[]; extra?: { ma?: boolean } }[] = [
  { type: "above_ma", label: "Close above its average", params: [{ key: "n", label: "days", min: 2, max: 300, step: 1, default: 50 }], extra: { ma: true } },
  { type: "below_ma", label: "Close below its average", params: [{ key: "n", label: "days", min: 2, max: 300, step: 1, default: 50 }], extra: { ma: true } },
  {
    type: "fast_above_slow",
    label: "Fast average above slow",
    params: [
      { key: "fast", label: "fast", min: 2, max: 200, step: 1, default: 20 },
      { key: "slow", label: "slow", min: 5, max: 300, step: 1, default: 100 },
    ],
  },
  {
    type: "fast_below_slow",
    label: "Fast average below slow",
    params: [
      { key: "fast", label: "fast", min: 2, max: 200, step: 1, default: 20 },
      { key: "slow", label: "slow", min: 5, max: 300, step: 1, default: 100 },
    ],
  },
  {
    type: "rsi_below",
    label: "RSI below",
    params: [
      { key: "n", label: "period", min: 2, max: 50, step: 1, default: 14 },
      { key: "level", label: "level", min: 1, max: 99, step: 1, default: 30 },
    ],
  },
  {
    type: "rsi_above",
    label: "RSI above",
    params: [
      { key: "n", label: "period", min: 2, max: 50, step: 1, default: 14 },
      { key: "level", label: "level", min: 1, max: 99, step: 1, default: 70 },
    ],
  },
  { type: "new_high", label: "Close above the N-day high", params: [{ key: "n", label: "days", min: 2, max: 250, step: 1, default: 20 }] },
  { type: "new_low", label: "Close below the N-day low", params: [{ key: "n", label: "days", min: 2, max: 250, step: 1, default: 10 }] },
  {
    type: "change_above",
    label: "N-day return above",
    params: [
      { key: "n", label: "days", min: 1, max: 365, step: 1, default: 30 },
      { key: "pct", label: "%", min: -90, max: 500, step: 1, default: 0 },
    ],
  },
  {
    type: "change_below",
    label: "N-day return below",
    params: [
      { key: "n", label: "days", min: 1, max: 365, step: 1, default: 30 },
      { key: "pct", label: "%", min: -90, max: 500, step: 1, default: 0 },
    ],
  },
  { type: "ibs_below", label: "Close in the bottom of the day's range", params: [{ key: "level", label: "% of range", min: 1, max: 99, step: 1, default: 20 }] },
  { type: "ibs_above", label: "Close in the top of the day's range", params: [{ key: "level", label: "% of range", min: 1, max: 99, step: 1, default: 50 }] },
  {
    type: "below_lower_band",
    label: "Close below the lower Bollinger band",
    params: [
      { key: "n", label: "days", min: 5, max: 100, step: 1, default: 20 },
      { key: "k", label: "std dev", min: 0.5, max: 4, step: 0.25, default: 2 },
    ],
  },
  {
    type: "above_upper_band",
    label: "Close above the upper Bollinger band",
    params: [
      { key: "n", label: "days", min: 5, max: 100, step: 1, default: 20 },
      { key: "k", label: "std dev", min: 0.5, max: 4, step: 0.25, default: 2 },
    ],
  },
  {
    type: "above_mid_band",
    label: "Close back above the band's average",
    params: [
      { key: "n", label: "days", min: 5, max: 100, step: 1, default: 20 },
      { key: "k", label: "std dev", min: 0.5, max: 4, step: 0.25, default: 2 },
    ],
  },
];

const condDef = (t: string) => CONDITIONS.find((c) => c.type === t);

/** A condition from untrusted input: known type, settings clamped to range. Null when unknown. */
export function parseCond(raw: unknown): Cond | null {
  const o = (raw ?? {}) as Record<string, unknown>;
  const def = condDef(String(o.type));
  if (!def) return null;
  const out: Record<string, unknown> = { type: def.type };
  for (const p of def.params) {
    const v = Number(o[p.key]);
    out[p.key] = Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.default;
  }
  if (def.extra?.ma) out.ma = o.ma === "ema" ? "ema" : "sma";
  return out as Cond;
}

export function parseCustom(raw: unknown): CustomSpec | { error: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 6).map(parseCond) : []);
  const entry = list(o.entry);
  const exit = list(o.exit);
  if (entry.some((c) => c === null) || exit.some((c) => c === null)) return { error: "Unknown condition in the rule." };
  if (!entry.length) return { error: "A rule needs at least one condition to buy." };
  const num = (v: unknown, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : undefined;
  };
  const stopPct = num(o.stopPct, 0.5, 90);
  const takePct = num(o.takePct, 0.5, 1000);
  const maxDays = num(o.maxDays, 1, 365);
  if (!exit.length && !stopPct && !takePct && !maxDays) return { error: "A rule needs a way out: a condition, a stop, a target or a maximum hold." };
  return {
    name: typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 60) : "My rule",
    entry: entry as Cond[],
    exit: exit as Cond[],
    ...(stopPct && { stopPct }),
    ...(takePct && { takePct }),
    ...(maxDays && { maxDays: Math.round(maxDays) }),
    sizePct: num(o.sizePct, 1, 100) ?? 100,
  };
}

/** What parsing changed from what the model asked for, so the reply can say so instead of hiding it. */
export function customChanges(raw: unknown, parsed: CustomSpec): string[] {
  const o = (raw ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  for (const side of ["entry", "exit"] as const) {
    const given = Array.isArray(o[side]) ? (o[side] as Record<string, unknown>[]) : [];
    if (given.length > 6) out.push(`Only the first 6 ${side} conditions were kept (${given.length} given).`);
    given.slice(0, 6).forEach((g, i) => {
      const def = CONDITIONS.find((c) => c.type === g.type);
      const kept = parsed[side][i] as unknown as Record<string, unknown> | undefined;
      if (!def || !kept) return;
      for (const p of def.params) {
        const asked = Number(g[p.key]);
        if (g[p.key] === undefined) out.push(`${def.label}: no ${p.label} given, so ${p.default} was used.`);
        else if (Number.isFinite(asked) && asked !== kept[p.key]) out.push(`${def.label}: ${p.label} ${asked} is outside ${p.min}-${p.max}, so ${kept[p.key]} was used.`);
      }
    });
  }
  const clampNote = (key: "stopPct" | "takePct" | "maxDays" | "sizePct", label: string) => {
    const asked = Number(o[key]);
    if (o[key] !== undefined && Number.isFinite(asked) && asked > 0 && parsed[key] !== undefined && asked !== parsed[key]) out.push(`${label} ${asked} was changed to ${parsed[key]} to fit the allowed range.`);
  };
  clampNote("stopPct", "Stop");
  clampNote("takePct", "Target");
  clampNote("maxDays", "Maximum hold");
  clampNote("sizePct", "Size");
  return out;
}

function holds(c: Cond, b: readonly Bar[]): boolean {
  const x = b[b.length - 1]!;
  const ma = (n: number, kind: "sma" | "ema" = "sma") => (kind === "ema" ? ema(b, n) : sma(b, n));
  switch (c.type) {
    case "above_ma":
      return x.close > ma(c.n, c.ma)!;
    case "below_ma":
      return x.close < ma(c.n, c.ma)!;
    case "fast_above_slow":
      return sma(b, c.fast)! > sma(b, c.slow)!;
    case "fast_below_slow":
      return sma(b, c.fast)! < sma(b, c.slow)!;
    case "rsi_below":
      return rsi(b, c.n)! < c.level;
    case "rsi_above":
      return rsi(b, c.n)! > c.level;
    case "new_high":
      return x.close > priorHigh(b, c.n)!;
    case "new_low":
      return x.close < priorLow(b, c.n)!;
    case "change_above":
      return change(b, c.n)! > c.pct / 100;
    case "change_below":
      return change(b, c.n)! < c.pct / 100;
    case "ibs_below":
      return ibs(x) <= c.level / 100;
    case "ibs_above":
      return ibs(x) >= c.level / 100;
    case "below_lower_band":
      return x.close < bollinger(b, c.n, c.k)!.lower;
    case "above_upper_band":
      return x.close > bollinger(b, c.n, c.k)!.upper;
    case "above_mid_band":
      return x.close >= bollinger(b, c.n, c.k)!.mid;
  }
}

/** History a condition needs before it can be read. */
function need(c: Cond): number {
  switch (c.type) {
    case "fast_above_slow":
    case "fast_below_slow":
      return Math.max(c.fast, c.slow);
    case "rsi_below":
    case "rsi_above":
      return c.n + 2;
    case "new_high":
    case "new_low":
    case "change_above":
    case "change_below":
      return c.n + 1;
    case "ibs_below":
    case "ibs_above":
      return 1;
    default:
      return c.n;
  }
}

export function condText(c: Cond): string {
  switch (c.type) {
    case "above_ma":
      return `close above its ${c.n}-day ${c.ma.toUpperCase()}`;
    case "below_ma":
      return `close below its ${c.n}-day ${c.ma.toUpperCase()}`;
    case "fast_above_slow":
      return `${c.fast}-day average above the ${c.slow}-day`;
    case "fast_below_slow":
      return `${c.fast}-day average below the ${c.slow}-day`;
    case "rsi_below":
      return `RSI(${c.n}) below ${c.level}`;
    case "rsi_above":
      return `RSI(${c.n}) above ${c.level}`;
    case "new_high":
      return `close above the ${c.n}-day high`;
    case "new_low":
      return `close below the ${c.n}-day low`;
    case "change_above":
      return `${c.n}-day return above ${c.pct}%`;
    case "change_below":
      return `${c.n}-day return below ${c.pct}%`;
    case "ibs_below":
      return `close in the bottom ${c.level}% of the day's range`;
    case "ibs_above":
      return `close in the top ${100 - c.level}% of the day's range`;
    case "below_lower_band":
      return `close below the ${c.n}-day, ${c.k}σ lower band`;
    case "above_upper_band":
      return `close above the ${c.n}-day, ${c.k}σ upper band`;
    case "above_mid_band":
      return `close back above the ${c.n}-day average`;
  }
}

export function describeCustom(s: CustomSpec): string {
  const exits = [
    ...s.exit.map(condText),
    ...(s.stopPct ? [`a ${s.stopPct}% stop`] : []),
    ...(s.takePct ? [`a ${s.takePct}% target`] : []),
    ...(s.maxDays ? [`${s.maxDays} days`] : []),
  ];
  return `Buy ${s.sizePct}% when ${s.entry.map(condText).join(" and ")}; sell on ${exits.join(", or ")}.`;
}

export function buildCustom(s: CustomSpec): Rule {
  const size = s.sizePct / 100;
  const warmup = Math.max(...s.entry.map(need), ...s.exit.map(need), 2) + 1;
  return {
    id: "custom",
    name: s.name,
    warmup,
    target: (b, st) => {
      const close = b[b.length - 1]!.close;
      if (st.held) {
        st.days = (st.days ?? 0) + 1;
        const out =
          s.exit.some((c) => holds(c, b)) ||
          (s.stopPct !== undefined && close <= st.entry! * (1 - s.stopPct / 100)) ||
          (s.takePct !== undefined && close >= st.entry! * (1 + s.takePct / 100)) ||
          (s.maxDays !== undefined && st.days >= s.maxDays);
        if (out) {
          st.held = 0;
          return 0;
        }
        return size;
      }
      if (s.entry.every((c) => holds(c, b))) {
        st.held = 1;
        st.days = 0;
        st.entry = close;
        return size;
      }
      return 0;
    },
  };
}

/* ------------------------------------------------------------- specs */

/** What the browser sends and stores: a preset with settings, or a custom rule. */
export type RuleSpec = { kind: "preset"; id: string; params?: Record<string, number> } | { kind: "custom"; custom: CustomSpec };

export function buildRule(raw: unknown): { rule: Rule; spec: RuleSpec } | { error: string } {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (o.kind === "custom") {
    const c = parseCustom(o.custom);
    if ("error" in c) return c;
    return { rule: buildCustom(c), spec: { kind: "custom", custom: c } };
  }
  const preset = presetById(String(o.id ?? ""));
  if (!preset) return { error: "Unknown rule." };
  const params = presetParams(preset, (o.params ?? {}) as Record<string, unknown>);
  return { rule: preset.build(params), spec: { kind: "preset", id: preset.id, params } };
}

export const specKey = (s: RuleSpec) => (s.kind === "custom" ? "custom" : s.id);

/* back-compat for the first version's names */
export const THREE_AVERAGES = presetById("three_averages")!.build({ a: 50, b: 150, c: 200 });
export const WEAK_CLOSE = presetById("weak_close")!.build({ entry: 20, exit: 50, days: 2, stop: 2.5 });
