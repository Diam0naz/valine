"use client";

import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useTrading } from "@/components/trading";
import { useTerminal } from "@/lib/terminal/store";
import { useYield } from "@/lib/yield/store";
import { buildProfile, type Profile } from "./model";

/** What the user reads in the attention feed: a topic counts as read after a few seconds in view. */
interface SocialState {
  reads: Record<string, number>;
  addRead: (topicId: string) => void;
  /** Topics the user hid. */
  muted: string[];
  mute: (topicId: string) => void;
  unmuteAll: () => void;
}

export const useSocial = create<SocialState>()(
  persist(
    (set) => ({
      reads: {},
      addRead: (id) => set((s) => ({ reads: { ...s.reads, [id]: Math.min(999, (s.reads[id] ?? 0) + 1) } })),
      muted: [],
      mute: (id) => set((s) => ({ muted: [...new Set([...s.muted, id])].slice(-100) })),
      unmuteAll: () => set({ muted: [] }),
    }),
    { name: "valine.social", version: 1 },
  ),
);

/** The trader as the attention feed sees them: journal, watchlist, paper positions, reading habits, limits. */
export function useProfile(): Profile {
  const { journal, settings } = useTrading();
  const watchlist = useTerminal((s) => s.watchlist);
  const overlays = useYield((s) => s.overlays);
  const reads = useSocial((s) => s.reads);
  // Recomputed at most once a minute for the decay; the inputs change rarely.
  const minute = Math.floor(Date.now() / 60_000);
  return useMemo(
    () =>
      buildProfile({
        journal,
        watchlist,
        holdings: overlays.map((o) => o.symbol),
        reads,
        maxTradeUsd: settings.risk.maxTradeUsd,
        paper: settings.paper,
        now: minute * 60_000,
      }),
    [journal, watchlist, overlays, reads, settings.risk.maxTradeUsd, settings.paper, minute],
  );
}
