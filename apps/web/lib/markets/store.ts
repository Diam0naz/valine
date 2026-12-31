"use client";

import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { cachedJson } from "../offline/fetch";
import { DEFAULT_FILTER, type MarketFilter, type MarketsBook } from "./model";

export type View = "markets" | "terminal";

/** Which screen is up, the table's filters and the starred tokens. Kept per browser. */
interface MarketsState {
  view: View;
  filter: MarketFilter;
  /** starred mints */
  watchlist: string[];
  setView: (v: View) => void;
  setFilter: (patch: Partial<MarketFilter>) => void;
  resetFilter: () => void;
  toggleWatch: (mint: string) => void;
}

export const useMarkets = create<MarketsState>()(
  persist(
    (set) => ({
      view: "markets",
      filter: DEFAULT_FILTER,
      watchlist: [],
      setView: (view) => set({ view }),
      setFilter: (patch) => set((s) => ({ filter: { ...s.filter, ...patch } })),
      resetFilter: () => set((s) => ({ filter: { ...DEFAULT_FILTER, sort: s.filter.sort } })),
      toggleWatch: (mint) =>
        set((s) => ({ watchlist: s.watchlist.includes(mint) ? s.watchlist.filter((m) => m !== mint) : [...s.watchlist, mint].slice(-200) })),
    }),
    {
      name: "valine.markets",
      version: 1,
      // the search box starts empty on every visit
      partialize: (s) => ({ view: s.view, filter: { ...s.filter, query: "" }, watchlist: s.watchlist }),
    },
  ),
);

/* One shared fetch of the book. Every 30 s while the page is up, every 10 s while real prices are still filling in. */
const SLOW_MS = 30_000;
const FAST_MS = 10_000;

export function useMarketsBook(active: boolean): { book: MarketsBook | null; error: string | null; stale: boolean; refresh: () => void } {
  const [state, setState] = useState<{ book: MarketsBook | null; error: string | null; stale: boolean }>({ book: null, error: null, stale: false });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!active) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let next = SLOW_MS;
      try {
        const r = await cachedJson<MarketsBook>("/api/markets", { source: "Markets" });
        if (stop) return;
        setState({ book: r.data, error: null, stale: r.stale });
        if (!r.stale && r.data.pending > 0) next = FAST_MS;
      } catch (e) {
        if (stop) return;
        setState((s) => ({ ...s, error: e instanceof Error ? e.message : "Markets unavailable" }));
      }
      if (!stop) timer = setTimeout(load, next);
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [active, nonce]);

  return { ...state, refresh: () => setNonce((n) => n + 1) };
}
