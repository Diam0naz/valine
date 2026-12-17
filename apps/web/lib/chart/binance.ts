// Ported from attention-fi app/trading_terminal/src/lib/providers/binance.ts:
// the shared socket unchanged, the provider trimmed to candles. Public endpoints, no API key.
import type { Candle, CandleProvider, ConnectionStatus, Timeframe, Unsubscribe } from "./types";

// Binance blocks some regions (the US among them) on api.binance.com. The
// market-data-only mirrors serve the same public klines and streams, so fall
// back to them and remember whichever host answered.
const HOSTS = [
  { rest: "https://api.binance.com/api/v3", ws: "wss://stream.binance.com:9443/stream" },
  { rest: "https://data-api.binance.vision/api/v3", ws: "wss://data-stream.binance.vision/stream" },
] as const;
/** Host REST requests start at: the last one that answered. */
let restIndex = 0;
/** Host the socket connects to; moves on when a connection never opens. Kept apart from REST. */
let wsIndex = 0;

/**
 * One shared multiplexed socket for the whole app. Streams are refcounted:
 * SUBSCRIBE on first listener, UNSUBSCRIBE when the last one leaves,
 * automatic resubscribe after reconnect with exponential backoff.
 */
class BinanceSocket {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<(data: unknown) => void>>();
  private statusListeners = new Set<(s: ConnectionStatus) => void>();
  private status: ConnectionStatus = "down";
  private msgId = 1;
  private backoff = 500;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUser = false;

  private setStatus(s: ConnectionStatus) {
    if (this.status === s) return;
    this.status = s;
    for (const cb of this.statusListeners) cb(s);
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  onStatus(cb: (s: ConnectionStatus) => void): Unsubscribe {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => this.statusListeners.delete(cb);
  }

  private ensureConnected() {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.closedByUser = false;
    this.setStatus("connecting");
    const ws = new WebSocket(HOSTS[wsIndex]!.ws);
    this.ws = ws;
    let opened = false;

    ws.onopen = () => {
      opened = true;
      this.backoff = 500;
      this.setStatus("live");
      const streams = [...this.listeners.keys()];
      if (streams.length > 0) this.send({ method: "SUBSCRIBE", params: streams });
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as {
          stream?: string;
          data?: unknown;
        };
        if (!msg.stream || msg.data === undefined) return;
        const subs = this.listeners.get(msg.stream);
        if (subs) for (const cb of subs) cb(msg.data);
      } catch {
        /* non-JSON control frame */
      }
    };
    ws.onclose = () => {
      this.ws = null;
      if (this.closedByUser) return;
      // Never opened: likely blocked here, so try the other host next time.
      if (!opened) wsIndex = (wsIndex + 1) % HOSTS.length;
      this.setStatus("down");
      if (this.listeners.size > 0) this.scheduleReconnect();
    };
    ws.onerror = () => {
      ws.close();
    };
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.listeners.size > 0) this.ensureConnected();
    }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 15000);
  }

  private send(payload: Record<string, unknown>) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ ...payload, id: this.msgId++ }));
    }
  }

  subscribe(stream: string, cb: (data: unknown) => void): Unsubscribe {
    let subs = this.listeners.get(stream);
    if (!subs) {
      subs = new Set();
      this.listeners.set(stream, subs);
      this.ensureConnected();
      this.send({ method: "SUBSCRIBE", params: [stream] });
    }
    subs.add(cb);
    return () => {
      const cur = this.listeners.get(stream);
      if (!cur) return;
      cur.delete(cb);
      if (cur.size === 0) {
        this.listeners.delete(stream);
        this.send({ method: "UNSUBSCRIBE", params: [stream] });
        if (this.listeners.size === 0 && this.ws) {
          this.closedByUser = true;
          this.ws.close();
          this.ws = null;
          this.setStatus("down");
        }
      }
    };
  }
}

interface BinanceKline {
  0: number; // open time ms
  1: string; // open
  2: string; // high
  3: string; // low
  4: string; // close
  5: string; // volume
}

interface KlineEvent {
  k: {
    t: number;
    o: string;
    h: string;
    l: string;
    c: string;
    v: string;
  };
}

/** GET a public REST path, starting at the host that last worked; 403/451 (regional block) try the next. */
/** A host that doesn't answer in this long counts as down (a blackholed host would otherwise hang for minutes). */
const REST_TIMEOUT_MS = 8_000;

async function restGet(query: string, what: string): Promise<Response> {
  let lastError: unknown = null;
  // Snapshot the start: concurrent requests move restIndex, and re-reading it mid-loop
  // could send this request back to the host that just failed.
  const first = restIndex;
  for (let i = 0; i < HOSTS.length; i++) {
    const idx = (first + i) % HOSTS.length;
    try {
      const r = await fetch(`${HOSTS[idx]!.rest}/${query}`, { signal: AbortSignal.timeout(REST_TIMEOUT_MS) });
      if (r.status === 403 || r.status === 451) {
        lastError = new Error(`Binance ${what} ${r.status}`);
        continue;
      }
      restIndex = idx;
      if (!r.ok) throw new Error(`Binance ${what} ${r.status}`);
      return r;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith(`Binance ${what}`)) throw e; // final HTTP error
      lastError = e; // network failure or CORS block
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Binance unreachable");
}

/** 24h rolling stats for one pair. */
export interface Ticker {
  symbol: string;
  last: number;
  open: number;
  high: number;
  low: number;
  /** quote-asset (USDT) volume */
  quoteVolume: number;
  changePct: number;
}

interface MiniTickerEvent {
  s: string;
  c: string;
  o: string;
  h: string;
  l: string;
  q: string;
}

function toTicker(symbol: string, c: string, o: string, h: string, l: string, q: string): Ticker {
  const last = parseFloat(c);
  const open = parseFloat(o);
  return {
    symbol,
    last,
    open,
    high: parseFloat(h),
    low: parseFloat(l),
    quoteVolume: parseFloat(q),
    changePct: open > 0 ? ((last - open) / open) * 100 : 0,
  };
}

export class BinanceProvider implements CandleProvider {
  readonly name = "binance";
  private socket = new BinanceSocket();

  async getCandles(
    symbol: string,
    tf: Timeframe,
    from: number,
    to: number,
  ): Promise<Candle[]> {
    const res = await restGet(
      `klines?symbol=${symbol.toUpperCase()}&interval=${tf}&startTime=${from * 1000}&endTime=${to * 1000}&limit=1000`,
      "klines",
    );
    const rows = (await res.json()) as BinanceKline[];
    return rows.map((r) => ({
      time: Math.floor(r[0] / 1000),
      open: parseFloat(r[1]),
      high: parseFloat(r[2]),
      low: parseFloat(r[3]),
      close: parseFloat(r[4]),
      volume: parseFloat(r[5]),
    }));
  }

  subscribeCandles(
    symbol: string,
    tf: Timeframe,
    cb: (c: Candle) => void,
  ): Unsubscribe {
    const stream = `${symbol.toLowerCase()}@kline_${tf}`;
    return this.socket.subscribe(stream, (data) => {
      const k = (data as KlineEvent).k;
      cb({
        time: Math.floor(k.t / 1000),
        open: parseFloat(k.o),
        high: parseFloat(k.h),
        low: parseFloat(k.l),
        close: parseFloat(k.c),
        volume: parseFloat(k.v),
      });
    });
  }

  /** 24h stats for many pairs in one request. Pairs Binance doesn't list are skipped. */
  async getTickers(symbols: string[]): Promise<Ticker[]> {
    const out: Ticker[] = [];
    // One bad symbol fails the whole batch request, so fetch individually on a 400.
    try {
      const res = await restGet(`ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(symbols))}`, "ticker");
      const rows = (await res.json()) as { symbol: string; lastPrice: string; openPrice: string; highPrice: string; lowPrice: string; quoteVolume: string }[];
      for (const r of rows) out.push(toTicker(r.symbol, r.lastPrice, r.openPrice, r.highPrice, r.lowPrice, r.quoteVolume));
      return out;
    } catch (e) {
      if (!(e instanceof Error && /ticker 400/.test(e.message)) || symbols.length === 1) throw e;
    }
    const each = await Promise.allSettled(symbols.map((s) => this.getTickers([s])));
    for (const r of each) if (r.status === "fulfilled") out.push(...r.value);
    return out;
  }

  /** Live 24h stats, about once a second. */
  subscribeTicker(symbol: string, cb: (t: Ticker) => void): Unsubscribe {
    return this.socket.subscribe(`${symbol.toLowerCase()}@miniTicker`, (data) => {
      const m = data as MiniTickerEvent;
      cb(toTicker(m.s, m.c, m.o, m.h, m.l, m.q));
    });
  }

  subscribeStatus(cb: (s: ConnectionStatus) => void): Unsubscribe {
    return this.socket.onStatus(cb);
  }
}
