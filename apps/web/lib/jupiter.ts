import { knownMint, normSymbol } from "./known-tokens";
import "server-only";

/**
 * Jupiter mainnet APIs: Tokens v2, Price v3 and Swap v2 (/order, /execute).
 * Works without a key at a low rate limit; set JUPITER_API_KEY for more.
 */

const BASE = (process.env.JUPITER_API_BASE || "https://api.jup.ag").replace(/\/+$/, "");
const TIMEOUT_MS = 10_000;

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function headers(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json", ...extra };
  if (process.env.JUPITER_API_KEY) h["x-api-key"] = process.env.JUPITER_API_KEY;
  return h;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: headers(),
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Jupiter ${path.split("?")[0]} returned HTTP ${res.status}: ${body.slice(0, 200)}`);
  return JSON.parse(body) as T;
}

/* ----------------------------------------------------------------- tokens */

interface RawToken {
  id: string;
  name: string;
  symbol: string;
  decimals: number;
  usdPrice?: number;
  mcap?: number;
  fdv?: number;
  liquidity?: number;
  holderCount?: number;
  isVerified?: boolean;
  organicScore?: number;
  organicScoreLabel?: string;
  tags?: string[];
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number };
  stats1h?: { priceChange?: number };
  stats24h?: { priceChange?: number; buyVolume?: number; sellVolume?: number };
  firstPool?: { createdAt?: string };
}

export interface TokenInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  usdPrice: number | null;
  priceChange1hPct: number | null;
  priceChange24hPct: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  marketCapUsd: number | null;
  holders: number | null;
  verified: boolean;
  organicScore: string | null;
  mintAuthorityDisabled: boolean | null;
  freezeAuthorityDisabled: boolean | null;
  topHoldersPct: number | null;
  firstPoolAt: string | null;
}

const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);

function toInfo(t: RawToken): TokenInfo {
  const vol = (num(t.stats24h?.buyVolume) ?? 0) + (num(t.stats24h?.sellVolume) ?? 0);
  return {
    mint: t.id,
    symbol: t.symbol,
    name: t.name,
    decimals: t.decimals,
    usdPrice: num(t.usdPrice),
    priceChange1hPct: num(t.stats1h?.priceChange),
    priceChange24hPct: num(t.stats24h?.priceChange),
    volume24hUsd: t.stats24h ? vol : null,
    liquidityUsd: num(t.liquidity),
    marketCapUsd: num(t.mcap),
    holders: num(t.holderCount),
    verified: t.isVerified === true,
    organicScore: t.organicScoreLabel ?? null,
    mintAuthorityDisabled: t.audit?.mintAuthorityDisabled ?? null,
    freezeAuthorityDisabled: t.audit?.freezeAuthorityDisabled ?? null,
    topHoldersPct: num(t.audit?.topHoldersPercentage),
    firstPoolAt: t.firstPool?.createdAt ?? null,
  };
}

const SEARCH_TTL_MS = 10 * 60_000;
const searchCache = new Map<string, { at: number; rows: Promise<TokenInfo[]> }>();

/**
 * Jupiter's token search, cached for ten minutes per query: keyless search is rate-limited, and the
 * chart, chat and feed ask about the same few tokens over and over. A 429 is retried once.
 */
export function searchTokens(query: string): Promise<TokenInfo[]> {
  const q = query.trim();
  const hit = searchCache.get(q);
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) return hit.rows;
  const load = async (): Promise<TokenInfo[]> => {
    const path = `/tokens/v2/search?query=${encodeURIComponent(q)}`;
    let rows: RawToken[];
    try {
      rows = await getJson<RawToken[]>(path);
    } catch (e) {
      if (!/HTTP 429/.test(e instanceof Error ? e.message : "")) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      rows = await getJson<RawToken[]>(path);
    }
    return Array.isArray(rows) ? rows.map(toInfo) : [];
  };
  const rows = load();
  searchCache.set(q, { at: Date.now(), rows });
  rows.catch(() => searchCache.delete(q));
  if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value!);
  return rows;
}

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Best match for a symbol, name or mint: an exact mint wins; otherwise an exact
 * symbol match, verified first, then by liquidity. Returns the other candidates
 * so the model can point out look-alikes.
 */
export async function resolveToken(query: string): Promise<{ token: TokenInfo; others: TokenInfo[] } | null> {
  const raw = query.trim().replace(/^\$/, "");
  if (!raw) return null;
  // Well-known symbols go straight to their checked mint: no look-alikes ("WIF" vs "$WIF").
  const q = knownMint(raw) ?? raw;
  const all = await searchTokens(q);
  if (all.length === 0) return null;
  const byMint = MINT_RE.test(q) ? all.find((t) => t.mint === q) : undefined;
  // Symbols compare without a leading "$" on either side.
  const exact = all.filter((t) => normSymbol(t.symbol) === normSymbol(q));
  const pool = byMint ? [byMint] : exact.length ? exact : all;
  const ranked = [...pool].sort(
    (a, b) => Number(b.verified) - Number(a.verified) || (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0),
  );
  const token = ranked[0]!;
  return { token, others: all.filter((t) => t.mint !== token.mint).slice(0, 4) };
}

/* ---------------------------------------------------------------- stocks */

/** A tokenized stock from Jupiter's `stocks` category: verified equities (xStocks, Ondo, Backpack…). */
export interface StockToken extends TokenInfo {
  tags: string[];
}

/**
 * Verified tokenized equities, ranked by trading volume over `interval`
 * (https://developers.jup.ag/docs/tokens/token-information, the `stocks` category). Each token's
 * tags carry `stocks`, `rwa` and its issuer, e.g. `xstocks`.
 */
export async function getStockTokens(limit = 100, interval: "1h" | "6h" | "24h" = "24h"): Promise<StockToken[]> {
  const path = `/tokens/v2/stocks/${interval}?limit=${Math.min(Math.max(1, Math.floor(limit)), 100)}`;
  let rows: RawToken[];
  try {
    rows = await getJson<RawToken[]>(path);
  } catch (e) {
    if (!/HTTP 429/.test(e instanceof Error ? e.message : "")) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    rows = await getJson<RawToken[]>(path);
  }
  return Array.isArray(rows) ? rows.map((t) => ({ ...toInfo(t), tags: Array.isArray(t.tags) ? t.tags : [] })) : [];
}

/* ----------------------------------------------------------------- prices */

export async function getPrices(mints: string[]): Promise<Record<string, number>> {
  const ids = [...new Set(mints)].join(",");
  const body = await getJson<Record<string, { usdPrice?: number } | null>>(`/price/v3?ids=${ids}`);
  const out: Record<string, number> = {};
  for (const [mint, v] of Object.entries(body)) {
    const p = num(v?.usdPrice);
    if (p !== null && p > 0) out[mint] = p;
  }
  return out;
}

/* ------------------------------------------------------------------- swap */

export interface JupiterOrder {
  requestId: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold?: string;
  slippageBps?: number;
  priceImpactPct?: string;
  priceImpact?: number;
  routePlan?: { percent?: number; swapInfo?: { label?: string } }[];
  feeBps?: number;
  feeMint?: string;
  platformFee?: { feeBps?: number; feeMint?: string; amount?: string };
  referralAccount?: string | null;
  inUsdValue?: number;
  outUsdValue?: number;
  router?: string;
  gasless?: boolean;
  /** base64 unsigned transaction; null without a taker, "" when it couldn't be built */
  transaction: string | null;
  errorCode?: number;
  errorMessage?: string;
  /** Set by Valine: whether the referral fee was sent with this order. */
  referralFeeBps?: number | null;
}

/** Referral fee from env, or null when either half is missing or out of range. */
export function referralParams(): { referralAccount: string; referralFee: number } | null {
  const account = process.env.JUPITER_REFERRAL_ACCOUNT?.trim();
  const fee = Number(process.env.JUPITER_REFERRAL_FEE_BPS ?? 50);
  if (!account || !MINT_RE.test(account)) return null;
  if (!Number.isInteger(fee) || fee < 50 || fee > 255) {
    console.warn(`[jupiter] JUPITER_REFERRAL_FEE_BPS=${process.env.JUPITER_REFERRAL_FEE_BPS} is outside 50-255; referral fee off`);
    return null;
  }
  return { referralAccount: account, referralFee: fee };
}

export async function getOrder(p: {
  inputMint: string;
  outputMint: string;
  /** raw integer amount of the input token */
  amount: string;
  /** wallet that will sign; omit for a quote only */
  taker?: string;
  /** Fixed slippage (Pulse's MEV cap). Omit to let Jupiter pick it in real time. */
  slippageBps?: number;
}): Promise<JupiterOrder> {
  const qs = new URLSearchParams({ inputMint: p.inputMint, outputMint: p.outputMint, amount: p.amount });
  if (p.taker) qs.set("taker", p.taker);
  if (p.slippageBps !== undefined) qs.set("slippageBps", String(Math.round(p.slippageBps)));
  const ref = referralParams();
  if (!ref) return { ...(await getJson<JupiterOrder>(`/swap/v2/order?${qs}`)), referralFeeBps: null };

  const withRef = new URLSearchParams(qs);
  withRef.set("referralAccount", ref.referralAccount);
  withRef.set("referralFee", String(ref.referralFee));
  try {
    return { ...(await getJson<JupiterOrder>(`/swap/v2/order?${withRef}`)), referralFeeBps: ref.referralFee };
  } catch (e) {
    // Jupiter rejects every order (HTTP 400) while the referral account isn't initialized.
    // Keep trading working without the fee rather than failing the user's order.
    if (!(e instanceof Error) || !/referral/i.test(e.message)) throw e;
    if (!referralWarned) {
      referralWarned = true;
      console.warn(`[jupiter] referral fee skipped: ${e.message}`);
    }
    return { ...(await getJson<JupiterOrder>(`/swap/v2/order?${qs}`)), referralFeeBps: null };
  }
}

let referralWarned = false;

export interface ExecuteResult {
  status: "Success" | "Failed";
  signature?: string;
  code?: number;
  error?: string;
  totalInputAmount?: string;
  totalOutputAmount?: string;
  inputAmountResult?: string;
  outputAmountResult?: string;
}

/** Sends a transaction the user already signed in their wallet. The server never signs. */
export async function executeOrder(signedTransaction: string, requestId: string): Promise<ExecuteResult> {
  const res = await fetch(`${BASE}/swap/v2/execute`, {
    method: "POST",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify({ signedTransaction, requestId }),
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.text();
  let parsed: ExecuteResult;
  try {
    parsed = JSON.parse(body) as ExecuteResult;
  } catch {
    throw new Error(`Jupiter /execute returned HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  if (!res.ok && !parsed.status) throw new Error(`Jupiter /execute returned HTTP ${res.status}: ${body.slice(0, 200)}`);
  return parsed;
}
