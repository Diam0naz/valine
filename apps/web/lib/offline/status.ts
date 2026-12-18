"use client";

import { create } from "zustand";

/**
 * Is the browser online, and which parts of the screen are showing saved data (and from when)?
 * The menubar badge reads this. Sources are short labels: "Feed", "Prices", "Charts"…
 */
interface OfflineState {
  online: boolean;
  stale: Record<string, number>;
  setOnline: (on: boolean) => void;
  markFresh: (source: string) => void;
  markStale: (source: string, at: number) => void;
}

export const useOffline = create<OfflineState>()((set) => ({
  online: true,
  stale: {},
  setOnline: (online) => set({ online }),
  markFresh: (source) =>
    set((s) => {
      if (!(source in s.stale)) return s;
      const { [source]: _, ...rest } = s.stale;
      return { stale: rest };
    }),
  markStale: (source, at) => set((s) => (s.stale[source] === at ? s : { stale: { ...s.stale, [source]: at } })),
}));

/** True when the browser says it has no network. */
export const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/** An error message that says so plainly when the cause is being offline. */
export function offlineMessage(e: unknown, what = "Nothing was sent"): string {
  if (isOffline() || (e instanceof TypeError && /fetch|network/i.test(e.message))) {
    return `You're offline. ${what}: try again when you're back online.`;
  }
  return e instanceof Error ? e.message : String(e);
}
