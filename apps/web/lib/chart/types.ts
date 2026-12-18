// Ported from attention-fi app/trading_terminal/src/lib/types.ts (candle subset).

export type Timeframe = "1m" | "5m" | "15m" | "1h" | "4h" | "1d" | "1w";

export const TIMEFRAMES: Timeframe[] = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800,
};

/** time is a unix timestamp in seconds (bar open time) */
export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Unsubscribe = () => void;

export type ConnectionStatus = "live" | "connecting" | "down";

export interface CandleProvider {
  readonly name: string;
  getCandles(symbol: string, tf: Timeframe, from: number, to: number): Promise<Candle[]>;
  /** `seed` is the last bar already loaded, for providers that build the forming bar themselves. */
  subscribeCandles(symbol: string, tf: Timeframe, cb: (c: Candle) => void, seed?: Candle): Unsubscribe;
  subscribeStatus(cb: (s: ConnectionStatus) => void): Unsubscribe;
}
