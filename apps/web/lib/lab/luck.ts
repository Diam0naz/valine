// The luck check (added 22 Dec): the more rule variants you try, the higher the bar a backtest has
// to clear. Pure; the server computes the return stats from the full unseen equity curve, the browser
// adds how many variants this device has tried, because only it knows.
//
// Method: the deflated Sharpe ratio (Bailey and López de Prado, "The Deflated Sharpe Ratio", 2014).
// Under no skill, the best Sharpe of N tries is expected to be about
//   SR0 = sqrt(1 / (T - 1)) * ((1 - γ) Φ⁻¹(1 - 1/N) + γ Φ⁻¹(1 - 1/(N e)))
// and the chance the real Sharpe beats SR0, allowing for skew and fat tails, is
//   DSR = Φ((SR - SR0) √(T - 1) / √(1 - skew·SR + (kurt - 1)/4 · SR²)).
// A result passes at DSR ≥ 0.95. With one try SR0 is 0 and this is the plain probabilistic Sharpe.

const EULER = 0.5772156649015329;
export const PASS_AT = 0.95;

export interface ReturnStats {
  /** per-period (daily) Sharpe, not annualised */
  sharpe: number;
  skew: number;
  /** kurtosis, not excess: 3 for a normal distribution */
  kurt: number;
  /** number of returns */
  n: number;
}

/** Stats of the period returns of an equity curve (oldest first). Null for under 30 points or no movement. */
export function returnStats(values: readonly number[]): ReturnStats | null {
  const r: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1]!;
    const b = values[i]!;
    if (a > 0 && b > 0) r.push(b / a - 1);
  }
  const n = r.length;
  if (n < 30) return null;
  const mean = r.reduce((s, x) => s + x, 0) / n;
  let m2 = 0;
  let m3 = 0;
  let m4 = 0;
  for (const x of r) {
    const d = x - mean;
    m2 += d * d;
    m3 += d * d * d;
    m4 += d * d * d * d;
  }
  m2 /= n;
  m3 /= n;
  m4 /= n;
  if (!(m2 > 0)) return null;
  const sd = Math.sqrt(m2);
  return { sharpe: mean / sd, skew: m3 / (sd * sd * sd), kurt: m4 / (m2 * m2), n };
}

/** Standard normal CDF (Abramowitz and Stegun 7.1.26 via erf; error under 1.5e-7). */
export function normCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Inverse standard normal CDF (Acklam's rational approximation; relative error under 1.2e-9). */
export function normInv(p: number): number {
  if (!(p > 0 && p < 1)) return p <= 0 ? -Infinity : Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

/** The Sharpe that the best of `trials` skill-free tries would reach by luck, per period. */
export function luckyBar(trials: number, n: number): number {
  const N = Math.max(1, Math.floor(trials));
  if (N < 2 || n < 2) return 0;
  return Math.sqrt(1 / (n - 1)) * ((1 - EULER) * normInv(1 - 1 / N) + EULER * normInv(1 - 1 / (N * Math.E)));
}

export interface LuckCheck {
  trials: number;
  /** annualised Sharpe of the result, and the annualised bar it had to clear */
  sharpeYear: number;
  barYear: number;
  /** probability the result beats luck, 0..1 */
  confidence: number;
  pass: boolean;
  text: string;
}

/** `periodsPerYear`: 365 for daily bars (crypto trades every day). */
export function luckCheck(stats: ReturnStats, trials: number, periodsPerYear = 365): LuckCheck {
  const N = Math.max(1, Math.floor(trials));
  const sr0 = luckyBar(N, stats.n);
  const sr = stats.sharpe;
  const denom = Math.sqrt(Math.max(1e-12, 1 - stats.skew * sr + ((stats.kurt - 1) / 4) * sr * sr));
  const confidence = normCdf(((sr - sr0) * Math.sqrt(stats.n - 1)) / denom);
  const pass = confidence >= PASS_AT;
  const k = Math.sqrt(periodsPerYear);
  const tries = N === 1 ? "the first variant you've tried" : `${N} variants tried on this device`;
  const text = pass
    ? `Passes the luck check: with ${tries}, there's a ${Math.round(confidence * 100)}% chance this beats the best a skill-free rule would show by luck.`
    : `Could be luck: with ${tries}, the bar is a Sharpe of ${(sr0 * k).toFixed(2)} a year and there's only a ${Math.round(confidence * 100)}% chance this result clears it (95% needed).`;
  return { trials: N, sharpeYear: sr * k, barYear: sr0 * k, confidence, pass, text };
}

/** A stable key for one tried variant: rule, settings, token, costs, switch and split all count. */
export function variantKey(v: { spec: unknown; token: string; costMultiplier: number; safetySwitch: boolean; split?: number | null }): string {
  return JSON.stringify([v.spec, v.token.toUpperCase(), v.costMultiplier, v.safetySwitch, v.split ?? null]);
}

// The history check (added 30 Dec): how many years of unseen data a result needs before its score
// means much. A Sharpe measured over Y years has a t-statistic of about Sharpe × √Y; Harvey, Liu and
// Zhu ("…and the Cross-Section of Expected Returns", 2016) argue a new finding should clear 3, so
//   years needed ≈ (3 ÷ annual Sharpe)²
// A Sharpe of 1 needs about 9 years, 2 needs about 2.25. Most young Solana tokens fall short, which
// is the point: a short history can't tell a real edge from a good run.

export const T_NEEDED = 3;

export interface HistoryCheck {
  /** years of unseen data a result with this Sharpe needs; null when the Sharpe isn't positive */
  yearsNeeded: number | null;
  yearsTested: number;
  enough: boolean;
  text: string;
}

/** Years of data a result with annual Sharpe `sharpeYear` needs, or null when it isn't positive. */
export function yearsNeeded(sharpeYear: number): number | null {
  return sharpeYear > 0 ? (T_NEEDED / sharpeYear) ** 2 : null;
}

export function historyCheck(sharpeYear: number, yearsTested: number): HistoryCheck {
  const need = yearsNeeded(sharpeYear);
  const y = (x: number) => (x >= 10 ? Math.round(x).toString() : x.toFixed(1));
  if (need === null) {
    return { yearsNeeded: null, yearsTested, enough: false, text: `No positive Sharpe on the unseen data, so no amount of history would make this score meaningful.` };
  }
  const enough = yearsTested >= need;
  const text = enough
    ? `Enough history: at a Sharpe of ${sharpeYear.toFixed(2)} a year, a score needs about ${y(need)} years of unseen data to mean much, and this test had ${y(yearsTested)}.`
    : `Too little history to trust: at a Sharpe of ${sharpeYear.toFixed(2)} a year, a score needs about ${y(need)} years of unseen data to mean much, and this test had ${y(yearsTested)}.`;
  return { yearsNeeded: need, yearsTested, enough, text };
}
