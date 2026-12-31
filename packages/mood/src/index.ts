/**
 * Market mood (added 22 Dec): trending, sideways, choppy or crash, from a token's own closes.
 * Pure: no I/O, no clock. The chart, the order card and the server can all call it.
 *
 * Two readings per bar, each ranked against the token's own past (up to a year of bars):
 * - trend: the efficiency ratio over `window` bars, |net move| / total path. 1 is a straight line,
 *   near 0 is back-and-forth. Ranking it against the token's own history means "trending for this
 *   token", not by some fixed number that suits BTC but not BONK.
 * - volatility: the standard deviation of log returns over `window` bars.
 *
 * Labels, in order:
 * - crash: the move over the window is down, in the token's worst 5%, with volatility in its top 20%;
 * - trending: the efficiency ratio is in the token's top 30% (up or down);
 * - choppy: not trending, and volatility in the top 40% (big swings both ways);
 * - sideways: quiet and directionless.
 *
 * The label changes only after two matching readings in a row, so one odd bar doesn't flip it.
 */

export type Mood = "trending" | "sideways" | "choppy" | "crash";
export type Direction = "up" | "down" | "flat";

export const MOOD_LABEL: Record<Mood, string> = {
  trending: "Trending",
  sideways: "Sideways",
  choppy: "Choppy",
  crash: "Crash",
};

export interface MoodOptions {
  /** bars per reading window */
  window?: number;
  /** bars of history to rank against: a year of this timeframe (365 daily, 8760 hourly) */
  yearBars?: number;
  /** fewest ranked readings before a label is given */
  minHistory?: number;
  /** matching readings in a row before the label switches */
  confirm?: number;
}

export interface MoodReading {
  mood: Mood;
  direction: Direction;
  /** percentile ranks, 0..1, against the token's own history */
  trendRank: number;
  volRank: number;
  moveRank: number;
  /** net move over the window, decimal */
  move: number;
}

export interface MoodResult extends MoodReading {
  /** index of the bar (in the closes passed) where the current label took hold */
  since: number;
  /** the latest raw reading, which may not have been confirmed yet */
  latest: MoodReading;
  /** bars ranked against */
  history: number;
}

const DEFAULTS = { window: 20, yearBars: 365, minHistory: 60, confirm: 2 };
const MAX_READINGS = 300;

/** Share of `sorted` (ascending) at or below `x`. */
function rank(sorted: readonly number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return sorted.length ? lo / sorted.length : 0.5;
}

interface Raw {
  er: number;
  vol: number;
  move: number;
}

function raws(closes: readonly number[], w: number): (Raw | null)[] {
  const out: (Raw | null)[] = closes.map(() => null);
  const logs = closes.map((c, i) => (i > 0 && c > 0 && closes[i - 1]! > 0 ? Math.log(c / closes[i - 1]!) : 0));
  for (let t = w; t < closes.length; t++) {
    const a = closes[t - w]!;
    const b = closes[t]!;
    if (!(a > 0) || !(b > 0)) continue;
    let path = 0;
    let sum = 0;
    let sq = 0;
    for (let i = t - w + 1; i <= t; i++) {
      path += Math.abs(closes[i]! - closes[i - 1]!);
      sum += logs[i]!;
      sq += logs[i]! * logs[i]!;
    }
    const mean = sum / w;
    const vol = Math.sqrt(Math.max(0, sq / w - mean * mean));
    out[t] = { er: path > 0 ? Math.abs(b - a) / path : 0, vol, move: b / a - 1 };
  }
  return out;
}

export function classify(trendRank: number, volRank: number, moveRank: number, move: number): Mood {
  if (move < 0 && moveRank <= 0.05 && volRank >= 0.8) return "crash";
  if (trendRank >= 0.7) return "trending";
  if (volRank >= 0.6) return "choppy";
  return "sideways";
}

/**
 * The mood at the last bar of `closes` (oldest first, closed bars only), or null when there isn't
 * enough history to rank against.
 */
export function moodOf(closes: readonly number[], opts: MoodOptions = {}): MoodResult | null {
  const o = { ...DEFAULTS, ...opts };
  const r = raws(closes, o.window);
  const readings: { i: number; reading: MoodReading }[] = [];
  // Each bar is ranked only against bars before it (up to a year back): no look-ahead.
  // Only the last few hundred bars are labelled (enough for the hysteresis to settle); each is still
  // ranked against up to a year before it.
  for (let t = Math.max(0, closes.length - MAX_READINGS); t < closes.length; t++) {
    const x = r[t];
    if (!x) continue;
    const past = r.slice(Math.max(0, t - o.yearBars), t + 1).filter((v): v is Raw => v !== null);
    if (past.length < o.minHistory) continue;
    const ers = past.map((v) => v.er).sort((a, b) => a - b);
    const vols = past.map((v) => v.vol).sort((a, b) => a - b);
    const moves = past.map((v) => v.move).sort((a, b) => a - b);
    const trendRank = rank(ers, x.er);
    const volRank = rank(vols, x.vol);
    const moveRank = rank(moves, x.move);
    const direction: Direction = x.move > 0.0005 ? "up" : x.move < -0.0005 ? "down" : "flat";
    readings.push({ i: t, reading: { mood: classify(trendRank, volRank, moveRank, x.move), direction, trendRank, volRank, moveRank, move: x.move } });
  }
  if (!readings.length) return null;

  let stable = readings[0]!;
  let since = stable.i;
  let streak: { mood: Mood; count: number } = { mood: stable.reading.mood, count: 1 };
  for (let k = 1; k < readings.length; k++) {
    const cur = readings[k]!;
    streak = cur.reading.mood === streak.mood ? { mood: streak.mood, count: streak.count + 1 } : { mood: cur.reading.mood, count: 1 };
    if (cur.reading.mood === stable.reading.mood) {
      stable = cur; // same label: keep its latest numbers
    } else if (streak.count >= o.confirm) {
      stable = cur;
      since = readings[k - o.confirm + 1]!.i;
    }
  }
  const latest = readings[readings.length - 1]!.reading;
  return { ...stable.reading, since, latest, history: Math.min(closes.length, o.yearBars) };
}

/** Bars in a year for a timeframe like "1h", "4h", "1d", "15m". */
export function yearBarsFor(timeframe: string): number {
  const m = /^(\d+)(m|h|d|w)$/.exec(timeframe);
  if (!m) return 365;
  const n = Number(m[1]);
  const perDay = m[2] === "m" ? 1440 / n : m[2] === "h" ? 24 / n : m[2] === "d" ? 1 / n : 1 / (7 * n);
  return Math.max(52, Math.round(perDay * 365));
}

/* ---------------------------------------------------------- does it fit */

export type IdeaStyle = "trend" | "breakout" | "momentum" | "reversion";

export interface Idea {
  side: "buy" | "sell";
  /** a lab rule's family, when the idea comes from one */
  style?: IdeaStyle;
  /** a sell into a stablecoin: getting out always fits */
  exit?: boolean;
}

/** A plain note when an idea doesn't suit the current mood; null when it does. */
export function moodMismatch(m: Pick<MoodReading, "mood" | "direction">, idea: Idea): string | null {
  if (idea.exit || idea.side === "sell") return null;
  if (m.mood === "crash") return "The market is in a crash: buying now is catching a falling price. Waiting for it to calm, or a much smaller size, fits better.";
  if (m.mood === "trending" && m.direction === "down") return "The price is trending down: this buy goes against the trend.";
  if (idea.style === "reversion" && m.mood === "trending") return "This is a buy-the-dip rule in a trending market, where dips can keep going.";
  if ((idea.style === "trend" || idea.style === "breakout" || idea.style === "momentum") && (m.mood === "sideways" || m.mood === "choppy"))
    return `This is a ${idea.style} rule in a ${m.mood} market, where trends fade fast and signals often fail.`;
  if (m.mood === "choppy") return "The market is choppy: prices swing both ways, so a close wrong-if gets hit often. A wider wrong-if with a smaller size fits better.";
  return null;
}

export function moodText(m: Pick<MoodReading, "mood" | "direction">): string {
  return m.mood === "trending" ? `Trending ${m.direction === "down" ? "down" : "up"}` : MOOD_LABEL[m.mood];
}
