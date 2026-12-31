"use client";

// The page's one Smart refresh scheduler (lib/chart/scheduler) and its settings.
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { FrameScheduler } from "./scheduler.ts";

export const refresh = new FrameScheduler({
  now: () => performance.now(),
  frame: (cb) => requestAnimationFrame(cb),
  later: (cb, ms) => setTimeout(cb, ms),
  clearLater: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
});

if (typeof document !== "undefined") {
  refresh.setPageHidden(document.hidden);
  document.addEventListener("visibilitychange", () => refresh.setPageHidden(document.hidden));
}

interface RefreshSettings {
  /** Smart refresh on (the default) or off, to compare. */
  smart: boolean;
  /** the speed meter in the chart toolbar */
  meter: boolean;
  setSmart(on: boolean): void;
  setMeter(on: boolean): void;
}

export const useRefresh = create<RefreshSettings>()(
  persist(
    (set) => ({
      smart: true,
      meter: false,
      setSmart: (smart) => {
        refresh.smart = smart;
        set({ smart });
      },
      setMeter: (meter) => set({ meter }),
    }),
    {
      name: "valine.refresh",
      onRehydrateStorage: () => (s) => {
        if (s) refresh.smart = s.smart;
      },
    },
  ),
);
