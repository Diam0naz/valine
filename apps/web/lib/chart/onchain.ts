"use client";

import { tickBar } from "./signals";
import { TIMEFRAME_SECONDS, type Candle, type CandleProvider, type ConnectionStatus, type Timeframe, type Unsubscribe } from "./types";

const POLL_MS = 30_000;
/** Price ticks between candle polls: one request for every on-chain pane, through the server's price cache. */
const TICK_MS = 5_000;

/* Shared ticker: mint -> listeners. Runs only while some pane listens and the page is visible. */
const tickers = new Map<string, Set<(price: number) => void>>();
let tickTimer: ReturnType<typeof setInterval> | null = null;
async function tick() {
  if (typeof document !== "undefined" && document.hidden) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const mints = [...tickers.keys()].slice(0, 50);
  if (!mints.length) return;
  try {
    const res = await fetch(`/api/prices?mints=${mints.join(",")}&maxAge=4`);
    if (!res.ok) return;
    const { prices } = (await res.json()) as { prices?: Record<string, number> };
    for (const [mint, price] of Object.entries(prices ?? {})) {
      if (price > 0) tickers.get(mint)?.forEach((cb) => cb(price));
    }
  } catch {
    /* the next tick tries again; the candle poll still runs */
  }
}
function onTick(mint: string, cb: (price: number) => void): () => void {
  let set = tickers.get(mint);
  if (!set) tickers.set(mint, (set = new Set()));
  set.add(cb);
  tickTimer ??= setInterval(() => void tick(), TICK_MS);
  return () => {
    set!.delete(cb);
    if (!set!.size) tickers.delete(mint);
    if (!tickers.size && tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}


/**
 * Candles for any Solana token from its main on-chain pool, through /api/candles. The "symbol"
 * this provider takes is the token's mint. Bars come from polling the pool about every 30 seconds;
 * between polls, Jupiter's price moves the forming bar every 5 seconds. Not a stream: a stream
 * needs a keyed provider (Birdeye, Helius), which isn't chosen yet (docs/context.md, open questions).
 */
export class OnchainProvider implements CandleProvider {
  readonly name = "onchain";
  private status: ConnectionStatus = "down";
  private statusListeners = new Set<(s: ConnectionStatus) => void>();

  private setStatus(s: ConnectionStatus) {
    if (s === this.status) return;
    this.status = s;
    for (const cb of this.statusListeners) cb(s);
  }

  private async fetchCandles(mint: string, tf: Timeframe, limit: number, before?: number): Promise<Candle[]> {
    const q = new URLSearchParams({ mint, tf, limit: String(limit) });
    if (before !== undefined) q.set("before", String(before));
    const res = await fetch(`/api/candles?${q}`);
    const body = (await res.json().catch(() => ({}))) as { candles?: Candle[]; error?: string };
    if (!res.ok || !body.candles) throw new Error(body.error ?? `on-chain candles ${res.status}`);
    return body.candles;
  }

  async getCandles(mint: string, tf: Timeframe, from: number, to: number): Promise<Candle[]> {
    const bar = TIMEFRAME_SECONDS[tf];
    const limit = Math.min(1000, Math.max(1, Math.ceil((to - from) / bar) + 1));
    // Up to now: the latest page. Further back: the page ending just after `to`.
    const latest = Date.now() / 1000 - to < bar * 2;
    const candles = await this.fetchCandles(mint, tf, limit, latest ? undefined : to + bar);
    this.setStatus("live");
    return candles.filter((c) => c.time >= from && c.time <= to + bar);
  }

  subscribeCandles(mint: string, tf: Timeframe, cb: (c: Candle) => void, seed?: Candle): Unsubscribe {
    let stopped = false;
    // The forming bar, from the last poll or tick: ticks move it until the next poll replaces it.
    let last: Candle | undefined = seed;
    const poll = async () => {
      try {
        const recent = await this.fetchCandles(mint, tf, 3);
        if (stopped) return;
        this.setStatus("live");
        for (const c of recent) cb(c);
        const newest = recent[recent.length - 1];
        if (newest && (!last || newest.time >= last.time)) last = newest;
      } catch {
        if (!stopped) this.setStatus("connecting");
      }
    };
    const timer = setInterval(() => void poll(), POLL_MS);
    const offTick = onTick(mint, (price) => {
      if (stopped || !last) return;
      last = tickBar(last, price, TIMEFRAME_SECONDS[tf], Date.now() / 1000);
      cb(last);
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      offTick();
    };
  }

  subscribeStatus(cb: (s: ConnectionStatus) => void): Unsubscribe {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }
}

export const onchain = new OnchainProvider();
