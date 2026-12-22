import "server-only";
import { usMarketOpen } from "../yield/model";
import type { MarketStatus } from "./model";

// Real share prices from Finnhub (https://finnhub.io/docs/api/quote). The free key allows about 60
// calls a minute and quotes one symbol per call, so quotes are cached per ticker and refreshed a
// batch at a time: a full table fills in over a few minutes on a cold server.

const API = "https://finnhub.io/api/v1";
const TIMEOUT_MS = 8_000;
/** Most quotes refreshed by one request to /api/markets. */
const BATCH = 20;
const CONCURRENCY = 5;
/** How old a cached quote may get before it's refreshed: live in the session, slow otherwise. */
const TTL_OPEN_MS = 90_000;
const TTL_CLOSED_MS = 30 * 60_000;
const STATUS_TTL_MS = 60_000;

export const hasRealPrices = () => !!process.env.FINNHUB_API_KEY?.trim();

async function get<T>(path: string): Promise<T> {
  const key = process.env.FINNHUB_API_KEY?.trim();
  if (!key) throw new Error("FINNHUB_API_KEY is not set");
  const res = await fetch(`${API}${path}`, {
    headers: { accept: "application/json", "X-Finnhub-Token": key },
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 429) throw new RateLimited();
  if (!res.ok) throw new Error(`Finnhub ${path.split("?")[0]} returned HTTP ${res.status}`);
  return (await res.json()) as T;
}

class RateLimited extends Error {
  constructor() {
    super("Finnhub rate limit");
  }
}

/* ------------------------------------------------------------ market status */

let status: { at: number; value: MarketStatus } | null = null;

/** Clock-only answer for when there's no key or Finnhub is down. Holidays aren't modelled. */
export function clockStatus(now = new Date()): MarketStatus {
  const open = usMarketOpen(now);
  return { open, session: open ? "regular" : null, holiday: null };
}

export async function marketStatus(): Promise<MarketStatus> {
  if (!hasRealPrices()) return clockStatus();
  if (status && Date.now() - status.at < STATUS_TTL_MS) return status.value;
  try {
    const r = await get<{ isOpen?: boolean; session?: string | null; holiday?: string | null }>("/stock/market-status?exchange=US");
    const value: MarketStatus = { open: r.isOpen === true, session: r.session ?? null, holiday: r.holiday ?? null };
    status = { at: Date.now(), value };
    return value;
  } catch {
    return status?.value ?? clockStatus();
  }
}

/* ------------------------------------------------------------------- quotes */

interface Quote {
  price: number;
  /** unix seconds, from Finnhub */
  at: number;
}
const quotes = new Map<string, { q: Quote | null; fetchedAt: number }>();

async function fetchQuote(ticker: string): Promise<Quote | null> {
  const r = await get<{ c?: number; t?: number }>(`/quote?symbol=${encodeURIComponent(ticker)}`);
  // Finnhub answers an unknown symbol with zeros rather than an error.
  return typeof r.c === "number" && r.c > 0 && typeof r.t === "number" && r.t > 0 ? { price: r.c, at: r.t } : null;
}

/**
 * Real prices for `tickers` from the cache, after refreshing up to one batch of the stalest.
 * Returns what's known and how many tickers have never been priced yet.
 */
export async function realPrices(tickers: string[], open: boolean): Promise<{ prices: Map<string, Quote>; pending: number }> {
  const prices = new Map<string, Quote>();
  if (!hasRealPrices()) return { prices, pending: 0 };
  const ttl = open ? TTL_OPEN_MS : TTL_CLOSED_MS;
  const now = Date.now();
  const unique = [...new Set(tickers)];
  const due = unique
    .filter((t) => {
      const c = quotes.get(t);
      return !c || now - c.fetchedAt > ttl;
    })
    // never-fetched first, then the oldest
    .sort((a, b) => (quotes.get(a)?.fetchedAt ?? 0) - (quotes.get(b)?.fetchedAt ?? 0))
    .slice(0, BATCH);

  let limited = false;
  for (let i = 0; i < due.length && !limited; i += CONCURRENCY) {
    await Promise.all(
      due.slice(i, i + CONCURRENCY).map(async (t) => {
        try {
          quotes.set(t, { q: await fetchQuote(t), fetchedAt: Date.now() });
        } catch (e) {
          if (e instanceof RateLimited) limited = true;
          // other errors: keep the old quote and try again next time
        }
      }),
    );
  }

  let pending = 0;
  for (const t of unique) {
    const c = quotes.get(t);
    if (!c) pending += 1;
    else if (c.q) prices.set(t, c.q);
  }
  if (quotes.size > 2_000) quotes.delete(quotes.keys().next().value!);
  return { prices, pending };
}
