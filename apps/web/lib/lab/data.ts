import "server-only";
import { resolveToken } from "../jupiter";
import { NoPoolError, onchainCandles } from "../onchain";
import type { Bar } from "./engine";

// Daily history for the lab, as deep as the sources allow. Binance's public klines go back years
// (SOL to 2020) and page backwards 1,000 days at a time; it is blocked on some networks. On-chain
// candles (GeckoTerminal) only reach back to the top pool's creation, often months. The result says
// which source it used, so the lab can say how much the test can be trusted.

const HOSTS = ["https://api.binance.com/api/v3", "https://data-api.binance.vision/api/v3"];
const DAY = 86_400;
const TIMEOUT_MS = 8_000;

export interface History {
  bars: Bar[];
  source: "binance" | "onchain";
  symbol: string;
  mint?: string;
}

async function binancePage(pair: string, endTime?: number): Promise<Bar[] | "no_market"> {
  const q = `klines?symbol=${pair}&interval=1d&limit=1000${endTime ? `&endTime=${endTime * 1000}` : ""}`;
  let last: unknown = null;
  for (const host of HOSTS) {
    try {
      const res = await fetch(`${host}/${q}`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
      if (res.status === 400) return "no_market";
      if (!res.ok) throw new Error(`Binance ${res.status}`);
      const rows = (await res.json()) as [number, string, string, string, string][];
      return rows.map((r) => ({ time: Math.floor(r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4] }));
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error("Binance unreachable");
}

/** Closed days only: today's bar is still forming and would let a rule see a close that isn't final. */
const closed = (bars: Bar[], now: number) => bars.filter((b) => b.time + DAY <= now);

function dedupe(bars: Bar[]): Bar[] {
  const m = new Map(bars.map((b) => [b.time, b]));
  return [...m.values()].sort((a, b) => a.time - b.time);
}

const CACHE_MS = 15 * 60_000;
const cache = new Map<string, { at: number; h: Promise<History> }>();

/**
 * Up to `maxPages` x 1,000 daily bars for a token (symbol or mint), oldest first. Binance first for
 * symbols; on-chain by mint when Binance has no market or can't be reached.
 */
export function dailyHistory(query: string, maxPages = 6): Promise<History> {
  // Repeat runs (other costs, the safety switch, another rule) reuse the same history.
  const key = `${query.trim().toUpperCase()}:${maxPages}`;
  const hit = cache.get(key) ?? cache.get(`${query.trim().toUpperCase()}:6`);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.h;
  const h = load(query, maxPages);
  cache.set(key, { at: Date.now(), h });
  h.catch(() => cache.delete(key));
  return h;
}

async function load(query: string, maxPages: number): Promise<History> {
  const now = Math.floor(Date.now() / 1000);
  const q = query.trim();
  const isMint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q);
  const symbol = isMint ? q.slice(0, 6) : q.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (!isMint) {
    try {
      let all: Bar[] = [];
      let end: number | undefined;
      for (let p = 0; p < maxPages; p++) {
        const page = await binancePage(`${symbol}USDT`, end);
        if (page === "no_market") break;
        if (!page.length) break;
        all = dedupe([...page, ...all]);
        if (page.length < 1000) break;
        end = page[0]!.time - 1;
      }
      if (all.length) return { bars: closed(all, now), source: "binance", symbol };
    } catch {
      /* blocked or down: try on-chain */
    }
  }

  let mint = isMint ? q : undefined;
  if (!mint) {
    const found = await resolveToken(q);
    if (!found) throw new Error(`No Solana token found for "${q}".`);
    mint = found.token.mint;
  }
  let all: Bar[] = [];
  let before: number | undefined;
  for (let p = 0; p < Math.min(maxPages, 4); p++) {
    let page: Bar[];
    try {
      page = (await onchainCandles(mint, "1d", 1000, before)).map(({ time, open, high, low, close }) => ({ time, open, high, low, close }));
    } catch (e) {
      if (e instanceof NoPoolError || !all.length) throw e;
      break; // rate-limited part way: use what we have
    }
    if (!page.length) break;
    const fresh = page.filter((b) => !all.length || b.time < all[0]!.time);
    if (!fresh.length) break;
    all = dedupe([...fresh, ...all]);
    if (page.length < 900) break;
    before = all[0]!.time;
  }
  return { bars: closed(all, now), source: "onchain", symbol, mint };
}
