// Ported from attention-fi app/trading_terminal/src/lib/format.ts.

const SUB = "₀₁₂₃₄₅₆₇₈₉";
const subscript = (n: number) => String(n).replace(/\d/g, (d) => SUB[Number(d)]!);

/**
 * A price for display. Tiny prices show their leading zeros as a count, the way memecoin traders
 * read them: 0.0000019012 is "0.0₅1901" (five zeros after "0.", then four significant digits).
 * Everything at or above 0.0001 keeps plain decimals, with more of them the smaller the price.
 */
export function fmtPrice(p: number, precision?: number): string {
  if (!Number.isFinite(p)) return "—";
  if (precision !== undefined) return p.toFixed(precision);
  const abs = Math.abs(p);
  if (abs >= 10000) return p.toFixed(1);
  if (abs >= 100) return p.toFixed(2);
  if (abs >= 1) return p.toFixed(4);
  if (abs >= 0.01) return p.toFixed(6);
  if (abs === 0) return "0";
  // zeros between the decimal point and the first significant digit
  let zeros = Math.floor(-Math.log10(abs));
  let digits = Math.round(abs * 10 ** (zeros + 4));
  if (digits >= 10_000) {
    // rounding carried into another digit: 0.0000099999 -> 0.00001000
    zeros -= 1;
    digits = Math.round(digits / 10);
  }
  const sign = p < 0 ? "-" : "";
  if (zeros < 4) return sign + abs.toFixed(zeros + 5);
  return `${sign}0.0${subscript(zeros)}${String(digits).padStart(4, "0")}`;
}

export function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toFixed(2);
}

export function fmtPercent(n: number, signed = true): string {
  if (!Number.isFinite(n)) return "—";
  const sign = signed && n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

export function fmtCountdown(seconds: number): string {
  if (seconds < 0) seconds = 0;
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
