/**
 * Money as integers, never floats (docs/context.md, safety rules).
 *
 * - USD amounts are `bigint` micro-dollars: 1 USD = 1_000_000n. That is USDC's own base unit, so a
 *   USDC amount in base units is already a USD amount.
 * - Token amounts are `bigint` base units (lamports, etc.), with the token's `decimals`.
 * - Prices are `bigint` USD per whole token with 12 fixed decimals (`PRICE_SCALE`), enough for
 *   tokens priced at a fraction of a millionth of a dollar.
 *
 * Numbers from outside (API prices, UI inputs) are converted once, at the edge, with `toUnits`,
 * which parses the number's decimal form exactly. All arithmetic after that is integer and rounds
 * down, so a rail never sees a value larger than the user would actually spend.
 */

export type Micros = bigint;
export type BaseUnits = bigint;
/** USD per whole token, scaled by 10^12. */
export type Price = bigint;

export const USD_DECIMALS = 6;
export const MICRO = 1_000_000n;
export const PRICE_DECIMALS = 12;
export const PRICE_SCALE = 10n ** 12n;

const pow10 = (n: number) => 10n ** BigInt(n);

/**
 * A decimal number (string, or a JS number via its shortest exact decimal form) to an integer with
 * `decimals` places, rounding toward zero. Throws on anything that isn't a finite decimal.
 */
export function toUnits(value: string | number | bigint, decimals: number): bigint {
  if (typeof value === "bigint") return value * pow10(decimals);
  let s = typeof value === "number" ? numberToDecimal(value) : value.trim();
  if (!/^-?\d*\.?\d+$/.test(s) && !/^-?\d+\.?$/.test(s)) throw new Error(`Not a decimal amount: ${String(value)}`);
  const neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  const [int = "0", frac = ""] = s.split(".");
  const digits = (int || "0") + frac.padEnd(decimals, "0").slice(0, decimals);
  const n = BigInt(digits);
  return neg ? -n : n;
}

/** A JS number's decimal expansion without exponent notation ("1.9e-6" -> "0.0000019"). */
function numberToDecimal(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Not a finite amount: ${n}`);
  const s = String(n);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, lead, rest = "", expStr] = m;
  const exp = Number(expStr);
  const digits = lead! + rest;
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  return `${sign}${digits.padEnd(exp + 1, "0").slice(0, exp + 1)}${digits.length > exp + 1 ? `.${digits.slice(exp + 1)}` : ""}`;
}

/** An integer with `decimals` places back to a decimal string, trailing zeros trimmed. */
export function fromUnits(units: bigint, decimals: number): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const base = pow10(decimals);
  const int = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

export const usdToMicros = (usd: string | number): Micros => toUnits(usd, USD_DECIMALS);
export const priceOf = (usdPerToken: string | number): Price => toUnits(usdPerToken, PRICE_DECIMALS);

/** For display only: micro-dollars as "$12.34" (cents, rounded down). */
export function formatUsd(m: Micros): string {
  const neg = m < 0n;
  const cents = (neg ? -m : m) / 10_000n;
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+$)/g, ",");
  return `${neg ? "-" : ""}$${whole}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** For display only. Never feed the result back into a calculation. */
export const microsToNumber = (m: Micros): number => Number(m) / 1e6;

/** USD value of `amount` base units of a token with `decimals` at `price`. Rounds down. */
export function valueOf(amount: BaseUnits, decimals: number, price: Price): Micros {
  return (amount * price) / (pow10(decimals) * pow10(PRICE_DECIMALS - USD_DECIMALS));
}

/** Base units of a token worth `usd` at `price`. Rounds down. Zero price gives zero. */
export function amountFor(usd: Micros, decimals: number, price: Price): BaseUnits {
  if (price <= 0n) return 0n;
  return (usd * pow10(decimals) * pow10(PRICE_DECIMALS - USD_DECIMALS)) / price;
}

/** Price implied by a fill: `usd` paid for `amount` base units. */
export function priceFrom(usd: Micros, amount: BaseUnits, decimals: number): Price {
  if (amount <= 0n) return 0n;
  return (usd * pow10(decimals) * pow10(PRICE_DECIMALS - USD_DECIMALS)) / amount;
}

/** `a * num / den`, rounding down. */
export const mulDiv = (a: bigint, num: bigint, den: bigint): bigint => (den === 0n ? 0n : (a * num) / den);

/** Share of `a` in basis points (1% = 100). */
export const bpsOf = (a: bigint, bps: bigint): bigint => (a * bps) / 10_000n;

/** Worst case if price goes from `entry` to `wrongIf`: the trade's value times the distance. No wrong-if: all of it. */
export function maxLossAt(tradeUsd: Micros, entry: Price, wrongIf: Price | null): Micros {
  if (wrongIf === null || wrongIf <= 0n || entry <= 0n) return tradeUsd;
  const dist = entry > wrongIf ? entry - wrongIf : wrongIf - entry;
  const loss = (tradeUsd * dist) / entry;
  return loss > tradeUsd ? tradeUsd : loss;
}
