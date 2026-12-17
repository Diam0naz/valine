"use client";

import { TIMEFRAME_SECONDS, type Candle, type CandleProvider, type ConnectionStatus, type Timeframe, type Unsubscribe } from "./types";

const POLL_MS = 30_000;

/**
 * Candles for any Solana token from its main on-chain pool, through /api/candles. The "symbol"
 * this provider takes is the token's mint. Live bars come from polling, about every 30 seconds.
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

  subscribeCandles(mint: string, tf: Timeframe, cb: (c: Candle) => void): Unsubscribe {
    let stopped = false;
    const poll = async () => {
      try {
        const recent = await this.fetchCandles(mint, tf, 3);
        if (stopped) return;
        this.setStatus("live");
        for (const c of recent) cb(c);
      } catch {
        if (!stopped) this.setStatus("connecting");
      }
    };
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  subscribeStatus(cb: (s: ConnectionStatus) => void): Unsubscribe {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }
}

export const onchain = new OnchainProvider();
