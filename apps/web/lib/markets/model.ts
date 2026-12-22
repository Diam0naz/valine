// Markets: tokenized stocks on Solana against the real share price. Pure and shared by the server
// (which builds the book) and the browser (which filters and sorts it). No React, no fetch.
//
// The gap is (token price / real share price) - 1. It only means something when the token is meant
// to track one share 1:1 and the real market is open; everything else is shown, but labelled.

/** Issuers we recognise from Jupiter's token tags. Anything else shows as "other". */
export const ISSUERS = ["xstocks", "ondo", "backpack", "prestocks", "other"] as const;
export type Issuer = (typeof ISSUERS)[number];
export const ISSUER_LABEL: Record<Issuer, string> = {
  xstocks: "xStocks",
  ondo: "Ondo",
  backpack: "Backpack",
  prestocks: "PreStocks",
  other: "Other",
};

export type AssetClass = "stock" | "etf";

/** What the real market is doing, from the stock-price provider (or the clock when it has no answer). */
export interface MarketStatus {
  open: boolean;
  /** "regular" | "pre-market" | "post-market" | null (closed) */
  session: string | null;
  holiday: string | null;
}

/** One tokenized stock as the server sends it. Prices are display numbers; nothing here feeds an order. */
export interface MarketRow {
  mint: string;
  symbol: string;
  name: string;
  issuer: Issuer;
  /** The listed share it tracks (TSLA for TSLAx), or null when we can't tell or there is none (pre-IPO). */
  ticker: string | null;
  assetClass: AssetClass;
  tokenPrice: number | null;
  token24hPct: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
  /** Real share price: the live price in the regular session, otherwise the last close. */
  realPrice: number | null;
  /** When the real price was set (unix seconds), as the provider reports it. */
  realAt: number | null;
}

export interface MarketsBook {
  at: string;
  market: MarketStatus;
  /** False when no stock-price key is set: tokens show, gaps don't. */
  realPrices: boolean;
  /** Tickers still waiting for a real price (the provider is rate-limited; they fill in over a few minutes). */
  pending: number;
  rows: MarketRow[];
}

/* -------------------------------------------------------------- tickers */

/** Jupiter tags each stock token with its issuer, e.g. ["stocks", "rwa", "xstocks"]. */
export function issuerOf(tags: readonly string[] | undefined): Issuer {
  const t = new Set((tags ?? []).map((x) => x.toLowerCase()));
  if (t.has("xstocks")) return "xstocks";
  if (t.has("ondo") || t.has("ondo-gm") || t.has("ondogm")) return "ondo";
  if (t.has("backpack") || t.has("backpack-securities")) return "backpack";
  if (t.has("prestocks")) return "prestocks";
  return "other";
}

/**
 * The listed ticker a token tracks, from its symbol: xStocks and Ondo add a lower-case suffix to the
 * upper-case ticker ("TSLAx", "TSLAon", "BRK.Bx"); Backpack uses the bare ticker ("TSLA"). Other
 * all-caps symbols (gold tokens like PAXG) have no share behind them, and pre-IPO tokens have no
 * listed price at all, so both return null.
 */
export function tickerOf(symbol: string, issuer: Issuer): string | null {
  if (issuer === "prestocks") return null;
  // Backpack lists its tokens under the bare ticker ("NVDA", "TSLA").
  if (issuer === "backpack") {
    const t = symbol.trim();
    return /^[A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?$/.test(t) && !NOT_SHARES.has(t) ? t : null;
  }
  const m = /^([A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?)([a-z]{1,3})$/.exec(symbol.trim());
  if (!m || NOT_SHARES.has(m[1]!)) return null;
  return m[1]!;
}

/** Commodity roots that look like tickers ("XAUt") but have no share price. */
const NOT_SHARES = new Set(["XAU", "XAG", "PAXG", "XPT", "XPD"]);

const ETF_TICKERS = new Set([
  "SPY", "QQQ", "IWM", "DIA", "VTI", "VOO", "GLD", "SLV", "USO", "TLT", "IBIT", "TQQQ", "SQQQ", "ARKK",
  "XLK", "XLF", "XLE", "SMH", "SOXX", "EEM", "EFA", "VEA", "VWO", "SCHD", "JEPI", "BITO", "ETHA", "IAU",
]);

export function assetClassOf(ticker: string | null, name: string): AssetClass {
  if (ticker && ETF_TICKERS.has(ticker)) return "etf";
  return /\b(ETF|Index Fund|Trust)\b/i.test(name) ? "etf" : "stock";
}

/* ------------------------------------------------------------------ gap */

/** A gap wider than this is far more likely a token that doesn't track one share than a real gap. */
export const RATIO_SUSPECT = 0.25;
/** Below this pool depth a gap can't be traded without moving the price, so it isn't "tradable now". */
export const THIN_LIQUIDITY_USD = 25_000;
/** A regular-session price older than this isn't live. */
export const STALE_SECONDS = 15 * 60;

export type GapStatus =
  /** real market open, live price, deep enough pool, plausible ratio */
  | "tradable"
  /** real market closed: the token drifts from the last close; there is nothing to arbitrage against */
  | "drift"
  /** pool under the liquidity floor */
  | "thin"
  /** gap so wide the token probably doesn't track one share (split, dividend ratio, wrong match) */
  | "check"
  /** no real price: no key, not fetched yet, pre-IPO, or no listed share */
  | "none";

/** Gap as a fraction (0.0123 = +1.23%): token above the share is positive. */
export function gapOf(row: Pick<MarketRow, "tokenPrice" | "realPrice">): number | null {
  const { tokenPrice: t, realPrice: r } = row;
  if (t === null || r === null || !(t > 0) || !(r > 0)) return null;
  return t / r - 1;
}

export function gapStatus(row: MarketRow, market: MarketStatus, nowSec: number): GapStatus {
  const gap = gapOf(row);
  if (gap === null) return "none";
  if (Math.abs(gap) > RATIO_SUSPECT) return "check";
  const live = market.open && market.session === "regular" && row.realAt !== null && nowSec - row.realAt <= STALE_SECONDS;
  if (!live) return "drift";
  if ((row.liquidityUsd ?? 0) < THIN_LIQUIDITY_USD) return "thin";
  return "tradable";
}

export const GAP_STATUS_LABEL: Record<GapStatus, string> = {
  tradable: "Live gap",
  drift: "Market closed",
  thin: "Thin pool",
  check: "Check ratio",
  none: "No price",
};

/* -------------------------------------------------------- filter + sort */

export const SORTS = ["liquidity", "widest", "above", "below", "change"] as const;
export type Sort = (typeof SORTS)[number];
export const SORT_LABEL: Record<Sort, string> = {
  liquidity: "Liquidity",
  widest: "Widest gap",
  above: "Most above share",
  below: "Most below share",
  change: "Token 24h",
};

export interface MarketFilter {
  query: string;
  assetClass: AssetClass | "all" | "watchlist";
  issuer: Issuer | "all";
  direction: "any" | "above" | "below";
  /** minimum |gap| as a fraction */
  minGap: number;
  tradableOnly: boolean;
  hideThin: boolean;
  sort: Sort;
}

export const DEFAULT_FILTER: MarketFilter = {
  query: "",
  assetClass: "all",
  issuer: "all",
  direction: "any",
  minGap: 0,
  tradableOnly: false,
  hideThin: true,
  sort: "liquidity",
};

export interface ViewRow extends MarketRow {
  gap: number | null;
  status: GapStatus;
}

export function viewRows(book: MarketsBook, f: MarketFilter, watchlist: readonly string[], nowSec: number): ViewRow[] {
  const q = f.query.trim().toLowerCase();
  const watched = new Set(watchlist);
  const rows = book.rows
    .map((r): ViewRow => ({ ...r, gap: gapOf(r), status: gapStatus(r, book.market, nowSec) }))
    .filter((r) => {
      if (q && !`${r.symbol} ${r.name} ${r.ticker ?? ""}`.toLowerCase().includes(q)) return false;
      if (f.assetClass === "watchlist" ? !watched.has(r.mint) : f.assetClass !== "all" && r.assetClass !== f.assetClass) return false;
      if (f.issuer !== "all" && r.issuer !== f.issuer) return false;
      if (f.hideThin && (r.liquidityUsd ?? 0) < THIN_LIQUIDITY_USD) return false;
      if (f.tradableOnly && r.status !== "tradable") return false;
      // Direction and size filters only apply to rows with a gap we trust.
      const g = r.status === "check" ? null : r.gap;
      if (f.direction !== "any" || f.minGap > 0) {
        if (g === null) return false;
        if (f.direction === "above" && g <= 0) return false;
        if (f.direction === "below" && g >= 0) return false;
        if (Math.abs(g) < f.minGap) return false;
      }
      return true;
    });
  const trusted = (r: ViewRow) => (r.status === "check" ? null : r.gap);
  const key: Record<Sort, (r: ViewRow) => number> = {
    liquidity: (r) => r.liquidityUsd ?? -1,
    widest: (r) => (trusted(r) === null ? -1 : Math.abs(trusted(r)!)),
    above: (r) => trusted(r) ?? -Infinity,
    below: (r) => (trusted(r) === null ? -Infinity : -trusted(r)!),
    change: (r) => r.token24hPct ?? -Infinity,
  };
  const k = key[f.sort];
  return rows.sort((a, b) => k(b) - k(a) || (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
}

export interface MarketsSummary {
  tokens: number;
  priced: number;
  tradable: number;
  above: number;
  below: number;
  widest: ViewRow | null;
}

/** The strip above the table: counts over the whole book, not the filtered view. */
export function summarize(book: MarketsBook, nowSec: number): MarketsSummary {
  const all = book.rows.map((r): ViewRow => ({ ...r, gap: gapOf(r), status: gapStatus(r, book.market, nowSec) }));
  const live = all.filter((r) => r.status === "tradable");
  const widest = live.reduce<ViewRow | null>((w, r) => (w === null || Math.abs(r.gap!) > Math.abs(w.gap!) ? r : w), null);
  return {
    tokens: all.length,
    priced: all.filter((r) => r.gap !== null).length,
    tradable: live.length,
    above: live.filter((r) => r.gap! > 0).length,
    below: live.filter((r) => r.gap! < 0).length,
    widest,
  };
}

/** The chat prompt behind a row's Trade button: it fills the chat box; nothing is sent or signed. */
export function tradePrompt(r: Pick<MarketRow, "symbol" | "mint" | "ticker">, gap: number | null, status: GapStatus): string {
  const where =
    gap === null || status === "none" || status === "check"
      ? ""
      : ` It's ${Math.abs(gap * 100).toFixed(2)}% ${gap > 0 ? "above" : "below"} the ${r.ticker} share${status === "drift" ? " (market closed, vs the last close)" : ""}.`;
  return `Buy $10 of ${r.symbol} (mint ${r.mint}).${where}`;
}
