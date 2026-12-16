// Shared by the server (building orders) and the browser (cards, journal). No secrets here.
import type { RiskSettings } from "@valine/risk";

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
}

/** What the chat proposes. Nothing runs until the user confirms (and, live, signs). */
export interface OrderDraft extends OrderPreview {
  id: string;
  side: "buy" | "sell";
  /** Token being bought or sold. */
  symbol: string;
  thesis: string;
  invalidation: string;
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
}
