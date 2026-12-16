"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { BinanceProvider } from "@/lib/chart/binance";
import { useCandleFeed } from "@/lib/chart/feed";
import { TIMEFRAMES, type ConnectionStatus, type Timeframe } from "@/lib/chart/types";
import { useTrading } from "../trading";
import { useWatchers } from "../watchers";
import { ChartPane, type ChartLine } from "./ChartPane";

const JOURNAL_LINES = 3;

// One provider for the app: Binance's public REST + websocket, no API key.
const provider = new BinanceProvider();

/** Binance spot pair for a token symbol: SOL -> SOLUSDT. */
export function binancePair(base: string): string {
  return `${base.trim().toUpperCase().replace(/[^A-Z0-9]/g, "")}USDT`;
}

export function ChartPanel({ base, onBaseChange }: { base: string; onBaseChange: (base: string) => void }) {
  const [tf, setTf] = useState<Timeframe>("1h");
  const [draft, setDraft] = useState(base);
  const [status, setStatus] = useState<ConnectionStatus>("down");
  const [error, setError] = useState<string | null>(null);
  const symbol = binancePair(base);
  const feed = useCandleFeed(provider, symbol, tf);
  const { watches } = useWatchers();
  const { journal } = useTrading();

  // Pending watch levels, plus entry and "wrong if" levels of the latest trades in this token.
  const lines = useMemo(() => {
    const sym = base.trim().toUpperCase();
    const out: ChartLine[] = [];
    for (const w of watches) {
      if (w.triggeredAt !== null || w.symbol.toUpperCase() !== sym) continue;
      out.push({
        price: w.level,
        tone: w.direction === "above" ? "up" : "down",
        title: `WATCH ${w.direction === "above" ? "↑" : "↓"}${w.order ? ` ${w.order.side.toUpperCase()}` : ""}`,
      });
    }
    const trades = journal.filter((e) => e.status === "filled" && e.symbol.toUpperCase() === sym && e.entryPrice);
    for (const e of trades.slice(0, JOURNAL_LINES)) {
      out.push({ price: e.entryPrice!, tone: "accent", title: `${e.side.toUpperCase()} ${e.mode === "paper" ? "(paper)" : ""}`.trim(), dotted: true });
      if (e.invalidationPrice && !e.invalidatedAt) {
        out.push({ price: e.invalidationPrice, tone: "down", title: "WRONG IF", dotted: true });
      }
    }
    return out;
  }, [watches, journal, base]);

  useEffect(() => setDraft(base), [base]);
  useEffect(() => provider.subscribeStatus(setStatus), []);
  useEffect(() => {
    setError(feed.error);
    return feed.subscribe(() => setError(feed.error));
  }, [feed]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (draft.trim()) onBaseChange(draft.trim().toUpperCase());
  }

  return (
    <section className="chart-panel">
      <div className="chart-toolbar">
        <form onSubmit={onSubmit}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Token symbol"
            maxLength={12}
          />
          <span className="muted">/USDT</span>
        </form>
        <div className="tf">
          {TIMEFRAMES.map((t) => (
            <button key={t} className={t === tf ? "on" : ""} onClick={() => setTf(t)}>
              {t}
            </button>
          ))}
        </div>
        <span className={`dot ${status}`} title={`Binance stream: ${status}`} />
      </div>
      <ChartPane feed={feed} symbol={symbol} lines={lines} />
      {error && (
        <p className="chart-error">
          {/klines 400\b/.test(error)
            ? `No Binance market for ${symbol}. The chat can still quote it from Jupiter.`
            : `Couldn't load Binance candles for ${symbol} (${error}).`}
        </p>
      )}
    </section>
  );
}
