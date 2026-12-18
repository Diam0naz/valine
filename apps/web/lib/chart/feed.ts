"use client";

// Ported from attention-fi app/trading_terminal/src/lib/chart/feed.ts; adds `error` for missing markets.

import { useEffect, useMemo } from "react";
import { cacheGet, cacheSet } from "../offline/db";
import { isOffline, useOffline } from "../offline/status";
import { TIMEFRAME_SECONDS, type Candle, type CandleProvider, type Timeframe } from "./types";

export type FeedEvent = "history" | "live";
type FeedListener = (event: FeedEvent) => void;

const INITIAL_BARS = 500;
const BACKFILL_BARS = 500;
/** Candles saved per chart for offline use, and how often live updates are saved. */
const SAVE_BARS = 1000;
const SAVE_EVERY_MS = 60_000;

/* Every open feed, so all of them re-sync when the network comes back (filling the bars missed). */
const openFeeds = new Set<CandleFeed>();
/* Feeds showing saved candles: the "Charts" entry in the offline badge clears when none are left. */
const staleFeeds = new Set<CandleFeed>();
function setStale(f: CandleFeed, at: number | null) {
  if (at === null) staleFeeds.delete(f);
  else staleFeeds.add(f);
  const oldest = Math.min(...[...staleFeeds].map((x) => x.savedAt ?? Infinity));
  if (!staleFeeds.size || !Number.isFinite(oldest)) useOffline.getState().markFresh("Charts");
  else useOffline.getState().markStale("Charts", oldest);
}
if (typeof window !== "undefined") {
  window.addEventListener("online", () => openFeeds.forEach((f) => void f.start()));
}

/**
 * Owns the candle array for one (symbol, timeframe): initial load, left-edge
 * backfill, and live bar updates. Consumers mutate chart series imperatively
 * from feed events — candle data never flows through React state.
 */
export class CandleFeed {
  candles: Candle[] = [];
  loading = false;
  /** true once the provider returns an empty page going backward */
  exhausted = false;
  /** set when the initial load fails (e.g. no such market on the provider) */
  error: string | null = null;
  /** when the candles on screen were saved, while they come from the offline cache; null when live */
  savedAt: number | null = null;

  private listeners = new Set<FeedListener>();
  private unsubLive: (() => void) | null = null;
  private disposed = false;
  /** bumped by every start(), so a load from an earlier start can tell it is stale */
  private generation = 0;
  private backfillInFlight = false;
  /** failed first loads in a row, and the pending retry */
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSave = 0;

  constructor(
    private provider: CandleProvider,
    readonly symbol: string,
    readonly timeframe: Timeframe,
  ) {}

  get barSeconds(): number {
    return TIMEFRAME_SECONDS[this.timeframe];
  }

  subscribe(cb: FeedListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  protected emit(event: FeedEvent) {
    if (this.disposed) return;
    for (const cb of this.listeners) cb(event);
  }

  /**
   * Load history, then follow live bars. Safe to call again after dispose(): React runs
   * effects twice in development (mount, cleanup, mount), and the second mount restarts here.
   */
  async start() {
    const generation = ++this.generation;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const stale = () => this.disposed || generation !== this.generation;
    this.disposed = false;
    this.unsubLive?.();
    this.unsubLive = null;
    this.error = null;
    this.loading = true;
    openFeeds.add(this);
    // Show the saved candles at once, before the network answers (or when it can't).
    if (this.candles.length === 0) {
      const saved = await cacheGet<Candle[]>(this.cacheKey);
      if (stale()) return;
      if (saved?.value.length && this.candles.length === 0) {
        this.candles = saved.value;
        this.savedAt = saved.at;
        this.emit("history");
      }
    }
    const now = Math.floor(Date.now() / 1000);
    const from = now - this.barSeconds * INITIAL_BARS;
    try {
      const candles = await this.provider.getCandles(this.symbol, this.timeframe, from, now);
      if (stale()) return;
      this.candles = candles;
      this.loading = false;
      this.savedAt = null;
      setStale(this, null);
      this.save(true);
      this.emit("history");
    } catch (e) {
      if (stale()) return;
      this.loading = false;
      if (this.savedAt !== null) {
        setStale(this, this.savedAt);
        // Offline with saved candles: keep them, and don't report an error (which would switch the
        // pane to another data source). Online but failing: report it, keeping the candles on screen.
        if (!isOffline()) this.error = e instanceof Error ? e.message : String(e);
      } else {
        this.error = e instanceof Error ? e.message : String(e);
      }
      this.emit("history");
      // A rate limit or a network blip shouldn't leave the chart blank for good: try again with
      // back-off (20s, 40s, 80s, then every 2 minutes) while the pane is open. A market that doesn't
      // exist fails the same way each time, which is harmless.
      const wait = Math.min(120_000, 20_000 * 2 ** this.retries++);
      this.retryTimer = setTimeout(() => {
        if (!stale()) void this.start();
      }, wait);
      return; // no live stream until the history loads
    }
    this.retries = 0;

    this.unsubLive = this.provider.subscribeCandles(this.symbol, this.timeframe, (bar) => {
      if (this.disposed || this.candles.length === 0) return;
      const last = this.candles[this.candles.length - 1]!;
      if (bar.time === last.time) {
        this.candles[this.candles.length - 1] = bar;
        this.emit("live");
      } else if (bar.time > last.time) {
        this.candles.push(bar);
        this.emit("live");
      }
      this.save(false);
    }, this.candles[this.candles.length - 1]);
  }

  private get cacheKey() {
    return `candles:${this.provider.name}:${this.symbol}:${this.timeframe}`;
  }

  /** Save the latest candles for offline use: after a load, then at most once a minute while live. */
  private save(force: boolean) {
    if (!this.candles.length || (!force && Date.now() - this.lastSave < SAVE_EVERY_MS)) return;
    this.lastSave = Date.now();
    void cacheSet(this.cacheKey, this.candles.slice(-SAVE_BARS));
  }

  /** Fetch an older page and prepend it. Safe to call repeatedly. */
  async loadOlder(): Promise<void> {
    if (this.backfillInFlight || this.exhausted || this.candles.length === 0) return;
    this.backfillInFlight = true;
    const oldest = this.candles[0]!.time;
    const from = oldest - this.barSeconds * BACKFILL_BARS;
    const to = oldest - this.barSeconds;
    try {
      const older = await this.provider.getCandles(this.symbol, this.timeframe, from, to);
      if (this.disposed) return;
      const fresh = older.filter((c) => c.time < oldest);
      if (fresh.length === 0) {
        this.exhausted = true;
      } else {
        this.candles = [...fresh, ...this.candles];
        this.emit("history");
      }
    } catch {
      /* transient backfill failure; the next left-edge approach retries */
    } finally {
      this.backfillInFlight = false;
    }
  }

  /** Stop the live stream. Subscribers keep their own subscriptions and remove them on cleanup. */
  dispose() {
    this.save(true);
    openFeeds.delete(this);
    setStale(this, null);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.disposed = true;
    this.unsubLive?.();
    this.unsubLive = null;
  }
}

export function useCandleFeed(
  provider: CandleProvider,
  symbol: string,
  timeframe: Timeframe,
): CandleFeed {
  const feed = useMemo(
    () => new CandleFeed(provider, symbol, timeframe),
    [provider, symbol, timeframe],
  );
  useEffect(() => {
    void feed.start();
    return () => feed.dispose();
  }, [feed]);
  return feed;
}

/** A feed for an optional second series (a compare overlay): none while symbol is null. */
export function useOptionalFeed(provider: CandleProvider, symbol: string | null, timeframe: Timeframe): CandleFeed | null {
  const feed = useMemo(() => (symbol ? new CandleFeed(provider, symbol, timeframe) : null), [provider, symbol, timeframe]);
  useEffect(() => {
    if (!feed) return;
    void feed.start();
    return () => feed.dispose();
  }, [feed]);
  return feed;
}
