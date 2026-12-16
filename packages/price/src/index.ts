/**
 * Live SOL/USD price with a primary source and a fallback.
 * Jupiter's price API is primary (Solana-native, no key);
 * CoinGecko is the fallback.
 */

export const WSOL_MINT = "So11111111111111111111111111111111111111112";

export type PriceSource = "jupiter" | "coingecko";

export interface SolPrice {
  usd: number;
  source: PriceSource;
  /** ISO timestamp of when Valine fetched the quote. */
  fetchedAt: string;
  /** 24h change in percent, when the source provides it. */
  change24hPct?: number;
}

type Fetch = typeof fetch;

const TIMEOUT_MS = 5_000;

function isPositiveNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

async function getJson(fetchImpl: Fetch, url: string): Promise<unknown> {
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  return res.json();
}

export async function fromJupiter(fetchImpl: Fetch = fetch): Promise<SolPrice> {
  const body = (await getJson(
    fetchImpl,
    `https://lite-api.jup.ag/price/v3?ids=${WSOL_MINT}`,
  )) as Record<string, { usdPrice?: unknown; priceChange24h?: unknown } | undefined>;
  const entry = body[WSOL_MINT];
  if (!entry || !isPositiveNumber(entry.usdPrice)) {
    throw new Error("Jupiter response had no usable SOL price");
  }
  return {
    usd: entry.usdPrice,
    source: "jupiter",
    fetchedAt: new Date().toISOString(),
    change24hPct:
      typeof entry.priceChange24h === "number" ? entry.priceChange24h : undefined,
  };
}

export async function fromCoinGecko(fetchImpl: Fetch = fetch): Promise<SolPrice> {
  const body = (await getJson(
    fetchImpl,
    "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true",
  )) as { solana?: { usd?: unknown; usd_24h_change?: unknown } };
  const usd = body.solana?.usd;
  if (!isPositiveNumber(usd)) {
    throw new Error("CoinGecko response had no usable SOL price");
  }
  const change = body.solana?.usd_24h_change;
  return {
    usd,
    source: "coingecko",
    fetchedAt: new Date().toISOString(),
    change24hPct: typeof change === "number" ? change : undefined,
  };
}

/** Tries each source in order and returns the first good quote. */
export async function getSolPrice(fetchImpl: Fetch = fetch): Promise<SolPrice> {
  const errors: string[] = [];
  for (const source of [fromJupiter, fromCoinGecko]) {
    try {
      return await source(fetchImpl);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(`All SOL price sources failed: ${errors.join("; ")}`);
}
