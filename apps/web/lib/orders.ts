import "server-only";
import { STABLE_MINTS, isExit } from "./portfolio/model";
import {
  PRICE_SCALE,
  amountFor,
  checkTrade,
  ladderSettings,
  maxLossAt,
  parseStep,
  microsToNumber,
  normalizeSettings,
  priceOf,
  toUnits,
  usdToMicros,
  valueOf,
} from "@valine/risk";
import { SOL_MINT, USDC_MINT, getOrder, getPrices, resolveToken, searchTokens, type JupiterOrder } from "./jupiter";
import { assessMev, shouldCap } from "./pulse/mev";
import type { JournalDigest, OrderPreview, TokenRef, TradeContext } from "./order-types";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const KNOWN: Record<string, TokenRef> = {
  USDC: { mint: USDC_MINT, symbol: "USDC", decimals: 6 },
  SOL: { mint: SOL_MINT, symbol: "SOL", decimals: 9 },
};

/**
 * Trading state from the browser. Missing or bad fields fall back to the safe side: paper mode,
 * rails on. The go-live step decides paper vs live and scales the limits here, on the server, so
 * every check below runs on the limits the user's step allows.
 */
export function parseTradeContext(input: unknown): TradeContext {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const loss = typeof src.lossTodayMicros === "string" && /^\d{1,20}$/.test(src.lossTodayMicros) ? src.lossTodayMicros : "0";
  const drawdown = typeof src.drawdownMicros === "string" && /^\d{1,20}$/.test(src.drawdownMicros) ? src.drawdownMicros : "0";
  const wallet = src.walletUsd === null || src.walletUsd === undefined ? NaN : Number(src.walletUsd);
  // Older browsers send only `paper`: live without a step is the small live step, never full limits.
  const step = "step" in src ? parseStep(src.step) : src.paper === false ? 1 : 0;
  return {
    settings: ladderSettings(normalizeSettings(src.settings), step),
    step,
    killSwitch: src.killSwitch === true,
    drawdownMicros: drawdown,
    lossTodayMicros: loss,
    walletUsd: Number.isFinite(wallet) && wallet >= 0 ? wallet : null,
    taker: typeof src.taker === "string" && ADDRESS_RE.test(src.taker) ? src.taker : null,
    // Paper when the step says so, and whenever the browser asks for paper (Devnet, where live swaps can't run).
    paper: step === 0 || src.paper === true,
    mevGuard: src.mevGuard !== false,
  };
}

const STABLES = STABLE_MINTS;

/** Token liquidity in USD from Jupiter, for the MEV check. Unknown is fine: the check skips it. */
async function liquidityOf(mint: string): Promise<number | null> {
  try {
    const t = (await searchTokens(mint)).find((x) => x.mint === mint);
    return t?.liquidityUsd ?? null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ token refs */

const refCache = new Map<string, { ref: TokenRef; at: number }>();
const REF_TTL_MS = 10 * 60_000;

/** Symbol and decimals for a mint (Jupiter Tokens API), cached for ten minutes. */
export async function tokenRefForMint(mint: string): Promise<TokenRef> {
  const known = Object.values(KNOWN).find((k) => k.mint === mint);
  if (known) return known;
  const hit = refCache.get(mint);
  if (hit && Date.now() - hit.at < REF_TTL_MS) return hit.ref;
  const found = await resolveToken(mint);
  if (!found || found.token.mint !== mint) throw new Error(`Unknown token mint ${mint}`);
  const ref = { mint, symbol: found.token.symbol, decimals: found.token.decimals };
  refCache.set(mint, { ref, at: Date.now() });
  return ref;
}

/** Display only: a raw amount as a decimal number. */
const toUi = (raw: string, decimals: number) => Number(raw) / 10 ** decimals;

function positiveRaw(raw: bigint): string {
  if (raw <= 0n) throw new Error("Amount is too small to trade.");
  if (raw >= 2n ** 64n) throw new Error("Amount is too large to trade.");
  return raw.toString();
}

/* ---------------------------------------------------------------- quote */

export type QuoteResult =
  | { ok: true; preview: OrderPreview; order: JupiterOrder }
  | { ok: false; violations: string[] };

/**
 * Prices the trade in USD, applies the risk rails, then asks Jupiter for an order.
 * Refuses (ok: false) before calling Jupiter when a rail is broken. With a taker,
 * Jupiter also returns an unsigned transaction for the user's wallet to sign.
 */
export async function quote(
  p: { input: TokenRef; output: TokenRef; amountRaw: string },
  trade: TradeContext,
  taker?: string,
  /** USD price at which the thesis is wrong: sets the trade's worst case for the daily loss cap. */
  wrongIf?: number | null,
): Promise<QuoteResult> {
  if (p.input.mint === p.output.mint) throw new Error("Input and output are the same token.");
  // The kill switch refuses before anything is priced or quoted (same check as the rails, run first).
  if (trade.killSwitch) {
    const stop = checkTrade({ trade: 1n, lossToday: 0n, killSwitch: true }, trade.settings);
    return { ok: false, violations: stop.violations.map((v) => v.message) };
  }
  if (!/^\d+$/.test(p.amountRaw) || p.amountRaw === "0") throw new Error("Invalid amount.");
  // An exit into a stablecoin needs no price lookup: the rails don't apply, and the stablecoin it
  // returns is its dollar value. One less call to fail when everyone is selling at once.
  const exit = isExit(p.input.mint, p.output.mint);
  // Money is integer from here on: micro-dollars, raw token units, 12-decimal prices.
  let usdMicros = 0n;
  let tradedPrice: bigint | null = null;
  let pricedAt: number | null = null;
  const traded = [p.input, p.output].find((t) => !STABLES.has(t.mint) && t.mint !== SOL_MINT) ?? (exit ? p.input : p.output);
  if (!exit) {
    const prices = await getPrices([p.input.mint, p.output.mint]);
    pricedAt = Date.now();
    const inputPrice = prices[p.input.mint];
    if (!inputPrice) throw new Error(`No live USD price for ${p.input.symbol}, so the risk check can't run.`);
    usdMicros = valueOf(BigInt(p.amountRaw), p.input.decimals, priceOf(inputPrice));
    const tp = prices[traded.mint];
    tradedPrice = tp ? priceOf(tp) : null;
  }
  const maxLoss = exit ? 0n : tradedPrice ? maxLossAt(usdMicros, tradedPrice, wrongIf && wrongIf > 0 ? priceOf(wrongIf) : null) : usdMicros;

  // The rails, including the exit exemption, live in @valine/risk: no caller can apply them differently.
  const check = checkTrade(
    {
      trade: exit ? 1n : usdMicros,
      lossToday: BigInt(trade.lossTodayMicros),
      maxLoss,
      wallet: trade.walletUsd === null ? null : usdToMicros(trade.walletUsd),
      exit,
      killSwitch: trade.killSwitch,
      drawdown: BigInt(trade.drawdownMicros),
      ...(pricedAt !== null && { priceAgeMs: Date.now() - pricedAt }),
    },
    trade.settings,
  );
  if (!check.ok) return { ok: false, violations: check.violations.map((v) => v.message) };

  const req = { inputMint: p.input.mint, outputMint: p.output.mint, amount: p.amountRaw, taker };
  const [first, liquidityUsd] = await Promise.all([getOrder(req), liquidityOf(traded.mint)]);
  let order = first;
  const built = (o: JupiterOrder) => !(o.errorMessage || o.errorCode || (taker && !o.transaction));
  if (!built(order)) {
    throw new Error(`Jupiter could not build this order: ${order.errorMessage ?? `code ${order.errorCode ?? "unknown"}`}`);
  }
  // An exit's size is the stablecoin it returns, at $1.
  if (exit) usdMicros = valueOf(BigInt(order.outAmount), p.output.decimals, PRICE_SCALE);
  const usd = microsToNumber(usdMicros);
  const impactOf = (o: JupiterOrder) =>
    typeof o.priceImpact === "number" ? o.priceImpact : o.priceImpactPct !== undefined ? Number(o.priceImpactPct) * 100 : NaN;
  const hops = (order.routePlan ?? []).length || 1;
  const mevIn = (o: JupiterOrder) => ({
    usd,
    priceImpactPct: Number.isFinite(impactOf(o)) ? impactOf(o) : null,
    slippageBps: typeof o.slippageBps === "number" ? o.slippageBps : null,
    liquidityUsd,
    hops,
  });
  let mev = assessMev(mevIn(order));
  let capped = false;
  // Pulse's guard: Jupiter's tolerance is looser than this quote needs, so ask again with the cap.
  // A fixed slippage puts Jupiter in "manual" mode, which can narrow routing; keep the first order if
  // the capped one can't be built or prices worse.
  if (trade.mevGuard && shouldCap(mev)) {
    try {
      const tight = await getOrder({ ...req, slippageBps: mev.capBps });
      if (built(tight) && Number(tight.outAmount) >= Number(order.outAmount) * 0.999) {
        order = tight;
        mev = assessMev(mevIn(order));
        capped = true;
      }
    } catch {
      /* keep Jupiter's own order */
    }
  }

  const impact = impactOf(order);
  const feeMint = order.feeMint ?? order.platformFee?.feeMint;
  const preview: OrderPreview = {
    input: p.input,
    output: p.output,
    amountRaw: p.amountRaw,
    inAmount: toUi(order.inAmount, p.input.decimals),
    outAmount: toUi(order.outAmount, p.output.decimals),
    usd,
    priceImpactPct: Number.isFinite(impact) ? impact : null,
    feeBps: typeof order.feeBps === "number" ? order.feeBps : null,
    feeSymbol: feeMint === p.input.mint ? p.input.symbol : feeMint === p.output.mint ? p.output.symbol : feeMint ?? null,
    referralFeeBps: order.referralFeeBps ?? null,
    route: [...new Set((order.routePlan ?? []).map((r) => r.swapInfo?.label).filter((l): l is string => !!l))],
    router: order.router ?? null,
    warnings: [...check.warnings.map((w) => w.message), ...(mev.risk === "high" ? [`Pulse: high MEV risk (${mev.reasons[0]}).`] : [])],
    quotedAt: new Date().toISOString(),
    slippageBps: typeof order.slippageBps === "number" ? order.slippageBps : null,
    minOutAmount: order.otherAmountThreshold ? toUi(order.otherAmountThreshold, p.output.decimals) : null,
    mev: { ...mev, capped },
    ...(exit && { riskExempt: true }),
    outRaw: order.outAmount,
    usdMicros: usdMicros.toString(),
    ...(tradedPrice !== null && { priceE12: tradedPrice.toString() }),
    ...(!exit && { maxLossMicros: maxLoss.toString() }),
  };
  return { ok: true, preview, order };
}

/* ---------------------------------------------------- chat → typed order */

export interface ProposeArgs {
  side: "buy" | "sell";
  token: string;
  amountUsd?: number;
  amountTokens?: number;
  /** Token to pay with (buy) or receive (sell). */
  quote?: "USDC" | "SOL";
}

/** Turns "buy $10 of SOL" into sized input/output tokens and a raw amount. */
export async function sizeOrder(a: ProposeArgs): Promise<{ input: TokenRef; output: TokenRef; amountRaw: string; symbol: string }> {
  if (a.side !== "buy" && a.side !== "sell") throw new Error('side must be "buy" or "sell".');
  const found = await resolveToken(a.token);
  if (!found) throw new Error(`No Solana token found for "${a.token}".`);
  const token: TokenRef = { mint: found.token.mint, symbol: found.token.symbol, decimals: found.token.decimals };
  // Default quote token: USDC, unless the token is USDC itself (then SOL).
  let quoteRef = KNOWN[a.quote ?? "USDC"] ?? KNOWN.USDC!;
  if (quoteRef.mint === token.mint) {
    if (a.quote) throw new Error(`Can't trade ${token.symbol} against itself.`);
    quoteRef = KNOWN.SOL!;
  }
  const [input, output] = a.side === "buy" ? [quoteRef, token] : [token, quoteRef];

  const hasUsd = typeof a.amountUsd === "number" && a.amountUsd > 0;
  const hasTokens = typeof a.amountTokens === "number" && a.amountTokens > 0;
  if (hasUsd === hasTokens) throw new Error("Give exactly one of amountUsd or amountTokens, as a positive number.");

  // The model's numbers become exact integers here, once.
  let raw: bigint;
  if (hasTokens) {
    if (a.side === "buy") throw new Error("For buys, give the size in USD (amountUsd).");
    raw = toUnits(a.amountTokens!, input.decimals);
  } else if (input.mint === USDC_MINT) {
    // "Buy $10 of SOL" means pay 10 USDC: USDC's base unit is the micro-dollar.
    raw = usdToMicros(a.amountUsd!);
  } else {
    const prices = await getPrices([input.mint]);
    const price = prices[input.mint];
    if (!price) throw new Error(`No live USD price for ${input.symbol}.`);
    raw = amountFor(usdToMicros(a.amountUsd!), input.decimals, priceOf(price));
  }
  return { input, output, amountRaw: positiveRaw(raw), symbol: token.symbol };
}

/* ------------------------------------------------------ journal digest */

const MAX_DIGEST = 30;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);

/** The browser's recent filled trades, for review_trades. Malformed entries are dropped. */
export function parseJournalDigest(input: unknown): JournalDigest[] {
  if (!Array.isArray(input)) return [];
  const out: JournalDigest[] = [];
  for (const raw of input.slice(0, MAX_DIGEST)) {
    const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const entryPrice = Number(e.entryPrice);
    const usd = Number(e.usd);
    const at = Number(e.at);
    const inv = Number(e.invalidationPrice);
    if (typeof e.mint !== "string" || !ADDRESS_RE.test(e.mint)) continue;
    if (e.side !== "buy" && e.side !== "sell") continue;
    if (!(entryPrice > 0) || !(usd >= 0) || !(at > 0)) continue;
    out.push({
      symbol: text(e.symbol, 20) ?? "?",
      mint: e.mint,
      side: e.side,
      entryPrice,
      usd,
      at,
      mode: e.mode === "live" ? "live" : "paper",
      thesis: text(e.thesis, 400),
      invalidation: text(e.invalidation, 400),
      invalidationPrice: inv > 0 ? inv : null,
      invalidated: e.invalidated === true,
    });
  }
  return out;
}
