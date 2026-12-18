"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ContextChoice } from "./process";

const today = () => new Date().toDateString();

interface CoachState {
  /** Coach mode: order cards ask for your calls before Confirm. On by default. */
  enabled: boolean;
  /** Your default risk per trade, % of account. */
  riskPct: number;
  /** Account size for sizing when no wallet value is known (paper). */
  paperAccountUsd: number;
  /** Your context call, good for the day it was made. */
  context: { day: string; choice: ContextChoice } | null;
  /** Lesson ids completed. */
  done: string[];
  /** Call-it-first drill results, newest first. */
  drills: { at: number; symbol: string; timeframe: string; score: number }[];

  setEnabled: (on: boolean) => void;
  setRiskPct: (p: number) => void;
  setPaperAccountUsd: (u: number) => void;
  setContext: (c: ContextChoice) => void;
  complete: (lesson: string) => void;
  addDrill: (d: CoachState["drills"][number]) => void;
}

export const useCoach = create<CoachState>()(
  persist(
    (set) => ({
      enabled: true,
      riskPct: 1,
      paperAccountUsd: 1000,
      context: null,
      done: [],
      drills: [],
      setEnabled: (enabled) => set({ enabled }),
      setRiskPct: (riskPct) => set({ riskPct: Math.min(5, Math.max(0.1, riskPct)) }),
      setPaperAccountUsd: (u) => set({ paperAccountUsd: Math.max(10, u) }),
      setContext: (choice) => set({ context: { day: today(), choice } }),
      complete: (lesson) => set((s) => (s.done.includes(lesson) ? s : { done: [...s.done, lesson] })),
      addDrill: (d) => set((s) => ({ drills: [d, ...s.drills].slice(0, 50) })),
    }),
    { name: "valine.coach", version: 1 },
  ),
);

/** Today's context call, or null once the day has turned. */
export function todaysContext(c: CoachState["context"]): ContextChoice | null {
  return c && c.day === today() ? c.choice : null;
}
