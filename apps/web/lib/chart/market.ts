"use client";

import { useEffect, useState } from "react";
import { BinanceProvider, type Ticker } from "./binance";

/** One provider for the app: Binance's public REST + websocket, no API key, one shared socket. */
export const binance = new BinanceProvider();

/** Binance spot pair for a token symbol: SOL -> SOLUSDT. */
export function binancePair(base: string): string {
  return `${base.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")}USDT`;
}

/**
 * Live 24h stats for a set of pairs: one REST snapshot, then the websocket's mini tickers.
 * A pair Binance doesn't list simply stays missing from the map.
 */
export function useTickers(pairs: string[]): Record<string, Ticker> {
  const key = pairs.join(",");
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  useEffect(() => {
    const list = key ? key.split(",") : [];
    if (list.length === 0) return;
    let live = true;
    const put = (t: Ticker) => live && setTickers((cur) => ({ ...cur, [t.symbol]: t }));
    binance
      .getTickers(list)
      .then((ts) => ts.forEach(put))
      .catch(() => {
        /* the stream below still fills in */
      });
    const unsubs = list.map((p) => binance.subscribeTicker(p, put));
    return () => {
      live = false;
      unsubs.forEach((u) => u());
    };
  }, [key]);
  return tickers;
}

/** Last 24 hourly closes for a sparkline, cached for five minutes across the app. */
const sparkCache = new Map<string, { at: number; closes: Promise<number[]> }>();
export function useSparkline(pair: string): number[] | null {
  const [closes, setCloses] = useState<number[] | null>(null);
  useEffect(() => {
    let hit = sparkCache.get(pair);
    if (!hit || Date.now() - hit.at > 5 * 60_000) {
      const now = Math.floor(Date.now() / 1000);
      hit = {
        at: Date.now(),
        closes: binance.getCandles(pair, "1h", now - 24 * 3600, now).then((cs) => cs.map((c) => c.close)),
      };
      hit.closes.catch(() => sparkCache.delete(pair));
      sparkCache.set(pair, hit);
    }
    let live = true;
    hit.closes.then((c) => live && setCloses(c)).catch(() => live && setCloses(null));
    return () => {
      live = false;
    };
  }, [pair]);
  return closes;
}
