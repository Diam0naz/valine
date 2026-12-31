/**
 * Risk rails for Valine trades (docs/context.md). Pure functions: no I/O, no clock reads (callers
 * pass `now`), so the same checks run in the browser, on the server and in tests. Money is integer
 * micro-dollars and base units throughout (see money.ts).
 *
 * The rails, on by default:
 * - max size per trade;
 * - a daily loss cap: once today's losses plus this trade's worst case (its loss at its wrong-if, or
 *   the whole trade without one) would pass the cap, new trades are refused until tomorrow;
 * - a warning when one trade is a large share of the wallet;
 * - a stale-price block: an order whose price is over a minute old is refused (added 22 Dec);
 * - a drawdown stop: once the account is down a set amount from its best point, new trades are
 *   refused until the user resumes on purpose (added 22 Dec);
 * - a kill switch: one tap blocks every order, exits included, until it's turned off (added 22 Dec).
 *
 * One exemption, decided 17 Dec 2026: a sell into a stablecoin (an exit) takes risk off, so it is
 * never refused by a rail. It can lock in a loss, but it stops a bigger one. It is flagged on the card.
 */
import { formatUsd, usdToMicros, valueOf, type BaseUnits, type Micros, type Price } from "./money.ts";

export interface RiskSettings {
  /** Largest single trade, in USD. */
  maxTradeUsd: number;
  /** Most the user may lose in a calendar day (their local day), in USD. */
  dailyLossCapUsd: number;
  /** Warn when one trade is more than this percent of the wallet's USD value. */
  walletWarnPct: number;
  /** Stop new trades once the account is this far below its best point (USD), until the user resumes. */
  drawdownStopUsd: number;
}

/** On by default: a new user starts with these. */
export const DEFAULT_RISK: RiskSettings = {
  maxTradeUsd: 50,
  dailyLossCapUsd: 50,
  walletWarnPct: 20,
  drawdownStopUsd: 150,
};

/** Bounds a user can set. Out-of-range values are clamped, junk falls back to the default. */
export const RISK_BOUNDS: Record<keyof RiskSettings, { min: number; max: number }> = {
  maxTradeUsd: { min: 1, max: 100_000 },
  dailyLossCapUsd: { min: 1, max: 1_000_000 },
  walletWarnPct: { min: 1, max: 100 },
  drawdownStopUsd: { min: 1, max: 1_000_000 },
};

const clamp = (n: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, n));

/**
 * Turns stored or user-sent settings into valid ones. Missing or invalid fields get defaults.
 * Dollar limits keep whole cents. The old `dailyCapUsd` (a spend cap) is not carried over: a loss
 * cap means something else, so it starts from the default.
 */
export function normalizeSettings(input: unknown): RiskSettings {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_RISK };
  for (const key of Object.keys(DEFAULT_RISK) as (keyof RiskSettings)[]) {
    const v = src[key];
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    if (typeof n === "number" && Number.isFinite(n)) {
      const c = clamp(n, RISK_BOUNDS[key]);
      out[key] = key === "walletWarnPct" ? Math.round(c) : Math.floor(c * 100) / 100;
    }
  }
  return out;
}

/* --------------------------------------------------------- daily loss */

/** A completed trade, as far as the loss cap cares. */
export interface Fill {
  /** Unix time in ms. */
  at: number;
  side: "buy" | "sell";
  /** The token bought or sold (not the stablecoin or SOL paid with). */
  mint: string;
  decimals: number;
  /** Token base units bought or sold. */
  amount: BaseUnits;
  /** Micro-dollars paid (buy) or received (sell). */
  usd: Micros;
}

/**
 * Start of the local calendar day containing `nowMs`, in ms.
 * `tzOffsetMin` is `Date#getTimezoneOffset()` (minutes behind UTC; -60 for UTC+1).
 */
export function startOfDay(nowMs: number, tzOffsetMin = 0): number {
  const DAY = 86_400_000;
  const local = nowMs - tzOffsetMin * 60_000;
  return local - (((local % DAY) + DAY) % DAY) + tzOffsetMin * 60_000;
}

export interface DayPnl {
  /** Realized P&L of today's sells against their average cost. */
  realized: Micros;
  /** Open P&L of what was bought today and is still held, at `marks`. Unpriced tokens count as zero. */
  open: Micros;
  /** realized + open */
  net: Micros;
  /** What the loss cap counts: the net loss, or zero on a winning day. */
  loss: Micros;
}

/**
 * Today's P&L from fills (any order) and current prices. Cost is the running average per token;
 * a sell takes its share of the cost, and of today's buys, pro rata.
 */
export function dayPnl(fills: readonly Fill[], marks: Readonly<Record<string, Price>>, sinceMs: number): DayPnl {
  const book = new Map<string, { qty: bigint; cost: bigint; todayQty: bigint; todayCost: bigint; decimals: number }>();
  let realized = 0n;
  for (const f of [...fills].filter((x) => Number.isFinite(x.at) && x.amount > 0n && x.usd >= 0n).sort((a, b) => a.at - b.at)) {
    const b = book.get(f.mint) ?? { qty: 0n, cost: 0n, todayQty: 0n, todayCost: 0n, decimals: f.decimals };
    if (f.side === "buy") {
      b.qty += f.amount;
      b.cost += f.usd;
      if (f.at >= sinceMs) {
        b.todayQty += f.amount;
        b.todayCost += f.usd;
      }
    } else if (b.qty > 0n) {
      const sold = f.amount > b.qty ? b.qty : f.amount;
      const cost = (b.cost * sold) / b.qty;
      if (f.at >= sinceMs) realized += (f.usd * sold) / f.amount - cost;
      const tq = (b.todayQty * sold) / b.qty;
      b.todayCost -= b.todayQty > 0n ? (b.todayCost * tq) / b.todayQty : 0n;
      b.todayQty -= tq;
      b.cost -= cost;
      b.qty -= sold;
    }
    book.set(f.mint, b);
  }
  let open = 0n;
  for (const [mint, b] of book) {
    const mark = marks[mint];
    if (b.todayQty > 0n && mark && mark > 0n) open += valueOf(b.todayQty, b.decimals, mark) - b.todayCost;
  }
  const net = realized + open;
  return { realized, open, net, loss: net < 0n ? -net : 0n };
}

/* --------------------------------------------------------- the check */

export type ViolationCode = "invalid_size" | "max_trade" | "daily_loss" | "kill_switch" | "stale_price" | "drawdown_stop";

/** An order priced longer ago than this is refused: the market may have moved under it. */
export const MAX_PRICE_AGE_MS = 60_000;

/** Null when a price `ageMs` old may still be traded on; otherwise why not. Junk ages are refused. */
export function stalePrice(ageMs: number): string | null {
  if (ageMs >= 0 && ageMs <= MAX_PRICE_AGE_MS) return null;
  return Number.isFinite(ageMs) && ageMs > 0
    ? `This price is ${Math.round(ageMs / 1000)} seconds old, past the ${MAX_PRICE_AGE_MS / 1000}-second limit. Get a fresh quote.`
    : "This order has no usable price time. Get a fresh quote.";
}
export type WarningCode = "wallet_share" | "wallet_unknown" | "exit";

export interface RiskCheck {
  /** false when any violation is present: the order must not be built. */
  ok: boolean;
  violations: { code: ViolationCode; message: string }[];
  warnings: { code: WarningCode; message: string }[];
  /** How much more the user can lose today before the cap. */
  lossRoomToday: Micros;
}

export interface TradeInput {
  /** Size of the trade, micro-dollars. */
  trade: Micros;
  /** Today's loss so far (DayPnl.loss). */
  lossToday: Micros;
  /** Worst case for this trade: its loss at its wrong-if (maxLossAt). Defaults to the whole trade. */
  maxLoss?: Micros;
  /** Wallet value, or null/undefined when unknown (paper mode, no wallet). */
  wallet?: Micros | null;
  /** A sell into a stablecoin: exempt from the size, loss and drawdown rails (not the kill switch or stale price). */
  exit?: boolean;
  /** The kill switch: true blocks every order. */
  killSwitch?: boolean;
  /** How old the price behind this order is, ms. Unknown (undefined) is not checked. */
  priceAgeMs?: number;
  /** How far the account is below its best point since the last resume (drawdownOf). */
  drawdown?: Micros;
}

export function checkTrade(input: TradeInput, settings: RiskSettings): RiskCheck {
  const s = normalizeSettings(settings);
  const cap = usdToMicros(s.dailyLossCapUsd);
  const lossToday = input.lossToday > 0n ? input.lossToday : 0n;
  const lossRoomToday = cap > lossToday ? cap - lossToday : 0n;
  const violations: RiskCheck["violations"] = [];
  const warnings: RiskCheck["warnings"] = [];
  const size = input.trade;

  // The kill switch comes first and stops everything, exits included: it's the user's "stop now".
  if (input.killSwitch) {
    violations.push({ code: "kill_switch", message: "The kill switch is on: every order is blocked. Turn it off in the menu bar to trade again." });
    return { ok: false, violations, warnings, lossRoomToday };
  }
  const stale = input.priceAgeMs === undefined ? null : stalePrice(input.priceAgeMs);
  if (stale) {
    violations.push({ code: "stale_price", message: stale });
    return { ok: false, violations, warnings, lossRoomToday };
  }
  if (size <= 0n) {
    violations.push({ code: "invalid_size", message: "Trade size must be a positive USD amount." });
    return { ok: false, violations, warnings, lossRoomToday };
  }
  if (input.exit) {
    warnings.push({ code: "exit", message: "Exit to a stablecoin: your size and daily loss limits don't apply." });
    return { ok: true, violations, warnings, lossRoomToday };
  }
  const max = usdToMicros(s.maxTradeUsd);
  if (size > max) {
    violations.push({ code: "max_trade", message: `${formatUsd(size)} is above your max trade size of ${formatUsd(max)}.` });
  }
  const worst = input.maxLoss !== undefined && input.maxLoss >= 0n && input.maxLoss <= size ? input.maxLoss : size;
  if (lossToday >= cap) {
    violations.push({
      code: "daily_loss",
      message: `You're down ${formatUsd(lossToday)} today, at your daily loss cap of ${formatUsd(cap)}. No new trades until tomorrow.`,
    });
  } else if (worst > lossRoomToday) {
    violations.push({
      code: "daily_loss",
      message: `If this trade is wrong you could lose ${formatUsd(worst)}, and you can only lose ${formatUsd(lossRoomToday)} more today (cap ${formatUsd(cap)}). Set a closer wrong-if or trade smaller.`,
    });
  }

  const stop = usdToMicros(s.drawdownStopUsd);
  if (input.drawdown !== undefined && input.drawdown >= stop) {
    violations.push({
      code: "drawdown_stop",
      message: `You're ${formatUsd(input.drawdown)} below your best point, past your ${formatUsd(stop)} drawdown stop. New trades are paused until you resume in Settings; exits still work.`,
    });
  }

  const wallet = input.wallet;
  if (wallet === null || wallet === undefined) {
    warnings.push({ code: "wallet_unknown", message: "Wallet value unknown, so the wallet-share check was skipped." });
  } else if (wallet <= 0n || size * 100n > wallet * BigInt(s.walletWarnPct)) {
    warnings.push({
      code: "wallet_share",
      message:
        wallet > 0n
          ? `This trade is ${((size * 100n) / wallet).toString()}% of your wallet (${formatUsd(wallet)}), above your ${s.walletWarnPct}% warning level.`
          : "Your wallet shows no USD value for this trade.",
    });
  }

  return { ok: violations.length === 0, violations, warnings, lossRoomToday };
}

export * from "./money.ts";
export * from "./drawdown.ts";
export * from "./ladder.ts";
export * from "./watch.ts";
