import "server-only";
import type { Candle, Timeframe } from "./chart/types";

// Server-side Binance klines for the chat's analyze_chart tool. Vercel's default region is in the
// US, where api.binance.com is blocked, so the market-data mirror is tried too.
const HOSTS = ["https://api.binance.com/api/v3", "https://data-api.binance.vision/api/v3"];
let preferred = 0;
const TIMEOUT_MS = 8_000;

export class NoMarketError extends Error {}

/** The latest `limit` candles of a Binance spot pair (e.g. SOLUSDT). */
export async function fetchCandles(pair: string, tf: Timeframe, limit = 300): Promise<Candle[]> {
  const query = `klines?symbol=${encodeURIComponent(pair)}&interval=${tf}&limit=${limit}`;
  let lastError: unknown = null;
  for (let i = 0; i < HOSTS.length; i++) {
    const idx = (preferred + i) % HOSTS.length;
    try {
      const res = await fetch(`${HOSTS[idx]}/${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
      if (res.status === 403 || res.status === 451) {
        lastError = new Error(`Binance ${res.status}`);
        continue;
      }
      preferred = idx;
      if (res.status === 400) throw new NoMarketError(`No Binance market for ${pair}.`);
      if (!res.ok) throw new Error(`Binance klines ${res.status}`);
      const rows = (await res.json()) as [number, string, string, string, string, string][];
      return rows.map((r) => ({
        time: Math.floor(r[0] / 1000),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      }));
    } catch (e) {
      if (e instanceof NoMarketError) throw e;
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Binance unreachable");
}

/** Binance spot pair for a token symbol: SOL -> SOLUSDT. Same rule as the chart panel. */
export function binancePair(base: string): string {
  return `${base.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")}USDT`;
}
