import "server-only";
import { getStockTokens, type StockToken } from "../jupiter";
import { hasRealPrices, marketStatus, realPrices } from "./finnhub";
import { assetClassOf, issuerOf, tickerOf, type MarketRow, type MarketsBook } from "./model";

// The Markets book: Jupiter's verified tokenized stocks, each next to its real share price.
// Token prices change fast and come in one call, so the list is cached for a minute.

const TOKENS_TTL_MS = 60_000;
let tokens: { at: number; rows: Promise<StockToken[]> } | null = null;

function stockTokens(): Promise<StockToken[]> {
  if (tokens && Date.now() - tokens.at < TOKENS_TTL_MS) return tokens.rows;
  const rows = getStockTokens(100, "24h");
  const entry = { at: Date.now(), rows };
  rows.catch(() => {
    if (tokens === entry) tokens = null;
  });
  tokens = entry;
  return rows;
}

export function toRow(t: StockToken): Omit<MarketRow, "realPrice" | "realAt"> {
  const issuer = issuerOf(t.tags);
  const ticker = tickerOf(t.symbol, issuer);
  return {
    mint: t.mint,
    symbol: t.symbol,
    name: t.name,
    issuer,
    ticker,
    assetClass: assetClassOf(ticker, t.name),
    tokenPrice: t.usdPrice,
    token24hPct: t.priceChange24hPct,
    liquidityUsd: t.liquidityUsd,
    volume24hUsd: t.volume24hUsd,
  };
}

export async function getMarketsBook(): Promise<MarketsBook> {
  const [list, market] = await Promise.all([stockTokens(), marketStatus()]);
  // Jupiter's category is verified-only; keep that guarantee if its answer ever changes.
  const base = list.filter((t) => t.verified).map(toRow);
  const tickers = base.map((r) => r.ticker).filter((t): t is string => t !== null);
  const { prices, pending } = await realPrices(tickers, market.open);
  const rows: MarketRow[] = base.map((r) => {
    const q = r.ticker ? prices.get(r.ticker) : undefined;
    return { ...r, realPrice: q?.price ?? null, realAt: q?.at ?? null };
  });
  return { at: new Date().toISOString(), market, realPrices: hasRealPrices(), pending, rows };
}
