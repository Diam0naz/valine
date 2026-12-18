"use client";

import { cachedJson } from "../offline/fetch";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PaperOverlay, YieldBook } from "./model";

/** Paper overlays: simulated, like paper trades. Live overlays need their own signing flow (not built). */
interface YieldState {
  overlays: PaperOverlay[];
  add: (o: PaperOverlay) => void;
  remove: (id: string) => void;
}

export const useYield = create<YieldState>()(
  persist(
    (set) => ({
      overlays: [],
      add: (o) => set((s) => ({ overlays: [o, ...s.overlays].slice(0, 30) })),
      remove: (id) => set((s) => ({ overlays: s.overlays.filter((o) => o.id !== id) })),
    }),
    { name: "valine.yield", version: 1 },
  ),
);

/* One shared fetch of the rate book for every card on the page, refreshed every five minutes. */
let book: YieldBook | null = null;
let error: string | null = null;
let inflight: Promise<void> | null = null;
let fetchedAt = 0;
const listeners = new Set<() => void>();
const TTL_MS = 5 * 60_000;

export function refreshYieldBook(force = false): Promise<void> {
  if (inflight) return inflight;
  if (!force && book && Date.now() - fetchedAt < TTL_MS) return Promise.resolve();
  inflight = cachedJson<YieldBook>("/api/yield", { source: "Yield rates" })
    .then((r) => {
      book = r.data;
      error = null;
      // a saved copy is retried at the next refresh, not trusted for five minutes
      fetchedAt = r.stale ? 0 : Date.now();
    })
    .catch((e: unknown) => {
      error = e instanceof Error ? e.message : "Yield rates unavailable";
    })
    .finally(() => {
      inflight = null;
      listeners.forEach((l) => l());
    });
  return inflight;
}

export function useYieldBook(): { book: YieldBook | null; error: string | null } {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    void refreshYieldBook();
    const t = setInterval(() => void refreshYieldBook(), TTL_MS);
    return () => {
      listeners.delete(l);
      clearInterval(t);
    };
  }, []);
  return { book, error };
}

export function yieldBookNow(): YieldBook | null {
  return book;
}
