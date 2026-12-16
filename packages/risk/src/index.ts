/**
 * Risk rails for Valine trades. Pure functions: no I/O, no clock reads
 * (callers pass `now`), so the same checks run in the browser, on the server
 * and in tests.
 *
 * Every trade's USD size counts toward the daily cap, buys and sells alike:
 * the cap limits how much the user trades per day, not only what they buy.
 */

export interface RiskSettings {
  /** Largest single trade, in USD. */
  maxTradeUsd: number;
  /** Most USD traded per calendar day (user's local day). */
  dailyCapUsd: number;
  /** Warn when one trade is more than this percent of the wallet's USD value. */
  walletWarnPct: number;
}

/** On by default: a new user starts with these. */
export const DEFAULT_RISK: RiskSettings = {
  maxTradeUsd: 50,
  dailyCapUsd: 200,
  walletWarnPct: 20,
};

/** Bounds a user can set. Out-of-range values are clamped, junk falls back to the default. */
export const RISK_BOUNDS: Record<keyof RiskSettings, { min: number; max: number }> = {
  maxTradeUsd: { min: 1, max: 100_000 },
  dailyCapUsd: { min: 1, max: 1_000_000 },
  walletWarnPct: { min: 1, max: 100 },
};

const clamp = (n: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, n));

/** Turns stored or user-sent settings into valid ones. Missing or invalid fields get defaults. */
export function normalizeSettings(input: unknown): RiskSettings {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_RISK };
  for (const key of Object.keys(DEFAULT_RISK) as (keyof RiskSettings)[]) {
    const v = src[key];
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    if (typeof n === "number" && Number.isFinite(n)) out[key] = clamp(n, RISK_BOUNDS[key]);
  }
  return out;
}

/** A completed trade (real or paper), as far as the rails care. */
export interface Fill {
  /** Unix time in ms. */
  at: number;
  usd: number;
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

/** USD traded at or after `sinceMs`. Ignores malformed entries. */
export function spentSince(fills: readonly Fill[], sinceMs: number): number {
  let sum = 0;
  for (const f of fills) {
    if (Number.isFinite(f.at) && Number.isFinite(f.usd) && f.usd > 0 && f.at >= sinceMs) sum += f.usd;
  }
  return sum;
}

export type ViolationCode = "invalid_size" | "max_trade" | "daily_cap";
export type WarningCode = "wallet_share" | "wallet_unknown";

export interface RiskCheck {
  /** false when any violation is present: the order must not be built. */
  ok: boolean;
  violations: { code: ViolationCode; message: string }[];
  warnings: { code: WarningCode; message: string }[];
  /** USD still allowed today before this trade. */
  remainingTodayUsd: number;
}

export interface TradeInput {
  /** USD size of the trade being considered. */
  tradeUsd: number;
  /** USD already traded today (see spentSince / startOfDay). */
  spentTodayUsd: number;
  /** Wallet value in USD, or null/undefined when unknown (paper mode, no wallet). */
  walletUsd?: number | null;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

export function checkTrade(input: TradeInput, settings: RiskSettings): RiskCheck {
  const s = normalizeSettings(settings);
  const spent = Number.isFinite(input.spentTodayUsd) && input.spentTodayUsd > 0 ? input.spentTodayUsd : 0;
  const remainingTodayUsd = Math.max(0, s.dailyCapUsd - spent);
  const violations: RiskCheck["violations"] = [];
  const warnings: RiskCheck["warnings"] = [];
  const size = input.tradeUsd;

  if (!Number.isFinite(size) || size <= 0) {
    violations.push({ code: "invalid_size", message: "Trade size must be a positive USD amount." });
    return { ok: false, violations, warnings, remainingTodayUsd };
  }
  if (size > s.maxTradeUsd) {
    violations.push({
      code: "max_trade",
      message: `${usd(size)} is above your max trade size of ${usd(s.maxTradeUsd)}.`,
    });
  }
  if (size > remainingTodayUsd) {
    violations.push({
      code: "daily_cap",
      message: `${usd(size)} would pass your daily cap of ${usd(s.dailyCapUsd)} (${usd(remainingTodayUsd)} left today).`,
    });
  }

  const wallet = input.walletUsd;
  if (wallet === null || wallet === undefined || !Number.isFinite(wallet)) {
    warnings.push({ code: "wallet_unknown", message: "Wallet value unknown, so the wallet-share check was skipped." });
  } else {
    const pct = wallet > 0 ? (size / wallet) * 100 : Infinity;
    if (pct > s.walletWarnPct) {
      warnings.push({
        code: "wallet_share",
        message:
          wallet > 0
            ? `This trade is ${pct.toFixed(0)}% of your wallet (${usd(wallet)}), above your ${s.walletWarnPct}% warning level.`
            : "Your wallet shows no USD value for this trade.",
      });
    }
  }

  return { ok: violations.length === 0, violations, warnings, remainingTodayUsd };
}
export * from "./watch.ts";
