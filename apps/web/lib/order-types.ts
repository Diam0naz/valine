// Shared by the server (building orders) and the browser (cards, journal). No secrets here.
import type { RiskSettings } from "@valine/risk";
import type { MevCheck } from "./jev/mev";

export interface TokenRef {
  mint: string;
  symbol: string;
  decimals: number;
}

/** A priced swap, as Jupiter quoted it. */
export interface OrderPreview {
  input: TokenRef;
  output: TokenRef;
  /** Raw integer amount of the input token. */
  amountRaw: string;
  inAmount: number;
  outAmount: number;
  /** Trade size in USD, priced by the server from Jupiter's Price API. */
  usd: number;
  priceImpactPct: number | null;
  /** Jupiter's fee in bps, and the token it is taken in. */
  feeBps: number | null;
  feeSymbol: string | null;
  /** Valine's referral fee in bps, when JUPITER_REFERRAL_ACCOUNT is set. */
  referralFeeBps: number | null;
  route: string[];
  router: string | null;
  /** Risk warnings (the trade is allowed). */
  warnings: string[];
  quotedAt: string;
  /** Slippage tolerance on the order (bps) and the minimum output it allows. */
  slippageBps?: number | null;
  minOutAmount?: number | null;
  /** Jev's MEV check; `capped` when Jev re-quoted with a tighter slippage than Jupiter picked. */
  mev?: MevCheck & { capped: boolean };
  /** A sell into a stablecoin: the size and daily rails were not applied. */
  riskExempt?: boolean;
}

/** What the chat proposes. Nothing runs until the user confirms (and, live, signs). */
export interface OrderDraft extends OrderPreview {
  id: string;
  side: "buy" | "sell";
  /** Token being bought or sold. */
  symbol: string;
  thesis: string;
  invalidation: string;
  /** Token price (USD) at which the thesis is wrong, when the invalidation is a price level. */
  invalidationPrice?: number | null;
}

/** Trading state the browser sends with each chat and order request. */
export interface TradeContext {
  settings: RiskSettings;
  /** USD already traded today in the current mode (from the local journal). */
  spentTodayUsd: number;
  walletUsd: number | null;
  /** Connected wallet address, or null. */
  taker: string | null;
  paper: boolean;
  /** Jev's MEV guard: cap Jupiter's slippage at what the quote needs. On unless turned off. */
  mevGuard: boolean;
}

export interface JournalEntry {
  id: string;
  /** ms */
  at: number;
  mode: "paper" | "live";
  side: "buy" | "sell";
  symbol: string;
  input: TokenRef;
  output: TokenRef;
  inAmount: number;
  outAmount: number;
  usd: number;
  status: "filled" | "failed";
  /** The user's "why" note, kept with the order. */
  why: string;
  signature?: string;
  error?: string;
  /** Mint of the token bought or sold, and its USD price at the fill. Used by the review. */
  mint?: string;
  entryPrice?: number;
  thesis?: string;
  invalidation?: string;
  invalidationPrice?: number | null;
  /** Live fills: how the fill compared with the quote (Jev's MEV audit). */
  fillAudit?: { shortfallBps: number; suspicious: boolean; text: string };
  /** When a review first saw the price past invalidationPrice (sticky). */
  invalidatedAt?: number;
}

/** The order a watch prepares when it fires. Sized and quoted only then, with the risk check. */
export interface WatchOrder {
  side: "buy" | "sell";
  amountUsd?: number;
  amountTokens?: number;
  quote?: "USDC" | "SOL";
  thesis: string;
  invalidation: string;
  invalidationPrice?: number | null;
}

/** A price watcher: fires once when the token's USD price crosses the level. */
export interface Watch {
  id: string;
  mint: string;
  symbol: string;
  direction: "above" | "below";
  level: number;
  /** Price when the watch was set, for context. */
  priceAtCreate: number | null;
  note: string;
  createdAt: number;
  triggeredAt: number | null;
  firedPrice?: number;
  order?: WatchOrder;
}

/** Filled trades the browser sends so the chat can review them. */
export interface JournalDigest {
  symbol: string;
  mint: string;
  side: "buy" | "sell";
  entryPrice: number;
  usd: number;
  at: number;
  mode: "paper" | "live";
  thesis?: string;
  invalidation?: string;
  invalidationPrice?: number | null;
  invalidated?: boolean;
}
