import "server-only";
import { getPrices, USDC_MINT } from "../jupiter";
import type { YieldAsset, YieldBook } from "./model";

// Kamino's public API (no key): https://api.kamino.finance/documentation. The xStocks market lists
// tokenized stocks as collateral that can borrow USDC. Rates move slowly: cached for five minutes.

const API = "https://api.kamino.finance";
/** Kamino's "xStocks Market", from GET /markets/batch/metadata (checked 17 Dec 2026). */
export const XSTOCKS_MARKET = process.env.KAMINO_XSTOCKS_MARKET || "5wJeMrUYECGq41fxRESKALVcHnNX26TAWy4W98yULsua";
const TTL_MS = 5 * 60_000;

interface Metric {
  reserve: string;
  liquidityToken: string;
  liquidityTokenMint: string;
  supplyApy: string;
  borrowApy: string;
  totalSupplyUsd: string;
  totalBorrowUsd: string;
}
interface CollateralRow {
  collateralReserve: string;
  borrowReserveTerms: { reserve: string; maxLtv: string; liquidationLtv: string }[];
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`Kamino ${res.status}`);
  return (await res.json()) as T;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

let cache: { at: number; book: Promise<YieldBook> } | null = null;

async function load(): Promise<YieldBook> {
  const [metrics, collateral] = await Promise.all([
    get<Metric[]>(`/kamino-market/${XSTOCKS_MARKET}/reserves/metrics`),
    get<{ collateralReserves: CollateralRow[] }>(`/markets/collateral-reserves?market=${XSTOCKS_MARKET}`),
  ]);
  const usdc = metrics.find((m) => m.liquidityTokenMint === USDC_MINT) ?? null;
  const assets: YieldAsset[] = metrics
    // Tokenized stocks only: xStocks symbols end in "x" (SPYx, TSLAx); skip stables and BTC.
    .filter((m) => m !== usdc && /x$/.test(m.liquidityToken))
    .map((m) => {
      const term = usdc
        ? collateral.collateralReserves
            .filter((c) => c.collateralReserve === m.reserve)
            .flatMap((c) => c.borrowReserveTerms)
            .find((t) => t.reserve === usdc.reserve)
        : undefined;
      return {
        symbol: m.liquidityToken,
        mint: m.liquidityTokenMint,
        reserve: m.reserve,
        supplyApy: num(m.supplyApy),
        borrowApy: num(m.borrowApy),
        supplyUsd: num(m.totalSupplyUsd),
        borrowUsd: num(m.totalBorrowUsd),
        usdcMaxLtv: term ? num(term.maxLtv) || null : null,
        usdcLiquidationLtv: term ? num(term.liquidationLtv) || null : null,
      };
    })
    .sort((a, b) => b.supplyUsd - a.supplyUsd);
  const prices = await getPrices(assets.map((a) => a.mint)).catch(() => ({}) as Record<string, number>);
  return {
    at: new Date().toISOString(),
    venue: "Kamino",
    market: XSTOCKS_MARKET,
    marketName: "xStocks Market",
    usdc: usdc ? { supplyApy: num(usdc.supplyApy), borrowApy: num(usdc.borrowApy), reserve: usdc.reserve } : null,
    assets,
    prices,
  };
}

/** Live rates for tokenized stocks on Kamino's xStocks market. */
export function getYieldBook(): Promise<YieldBook> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.book;
  const book = load();
  book.catch(() => {
    if (cache?.book === book) cache = null;
  });
  cache = { at: Date.now(), book };
  return book;
}
