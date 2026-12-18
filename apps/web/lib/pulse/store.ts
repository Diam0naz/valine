"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Prepared } from "@/components/watchers";
import { MAX_PLANS, type Plan } from "./plans";
import type { Signal } from "./signals";

/** A signal as Pulse logged it. */
export interface PulseEvent extends Signal {
  id: string;
  /** ms */
  at: number;
  /** Set when this event fired a plan. */
  planId?: string;
}

export interface PulseTake {
  take: string;
  priority: "low" | "watch" | "act";
  model: string;
  at: number;
}

export type PulseStatus = "idle" | "watching" | "thinking" | "offline";

const MAX_EVENTS = 120;

interface PulseState {
  /** Pulse on/off. Off: no detection, no takes. */
  enabled: boolean;
  /** Ask the fast model for a take on notable bursts. */
  narrate: boolean;
  status: PulseStatus;
  /** How many charts Pulse is reading. */
  watching: number;
  events: PulseEvent[];
  unread: number;
  take: PulseTake | null;
  plans: Plan[];
  /** Order cards prepared by fired plans, by plan id. In memory only. */
  prepared: Record<string, Prepared>;

  setEnabled: (v: boolean) => void;
  setNarrate: (v: boolean) => void;
  setStatus: (s: PulseStatus, watching?: number) => void;
  pushEvents: (e: PulseEvent[]) => void;
  markRead: () => void;
  clearEvents: () => void;
  setTake: (t: PulseTake | null) => void;
  addPlans: (p: Plan[]) => void;
  removePlan: (id: string) => void;
  updatePlan: (id: string, patch: Partial<Plan>) => void;
  setPrepared: (id: string, p: Prepared) => void;
}

export const usePulse = create<PulseState>()(
  persist(
    (set) => ({
      enabled: true,
      narrate: true,
      status: "idle",
      watching: 0,
      events: [],
      unread: 0,
      take: null,
      plans: [],
      prepared: {},

      setEnabled: (enabled) => set({ enabled, ...(!enabled && { status: "idle" as const }) }),
      setNarrate: (narrate) => set({ narrate }),
      setStatus: (status, watching) => set((s) => ({ status, watching: watching ?? s.watching })),
      pushEvents: (e) =>
        set((s) => ({ events: [...e.reverse(), ...s.events].slice(0, MAX_EVENTS), unread: s.unread + e.length })),
      markRead: () => set({ unread: 0 }),
      clearEvents: () => set({ events: [], unread: 0 }),
      setTake: (take) => set({ take }),
      addPlans: (p) =>
        set((s) => ({ plans: [...p, ...s.plans.filter((x) => !p.some((n) => n.id === x.id))].slice(0, MAX_PLANS) })),
      removePlan: (id) =>
        set((s) => {
          const { [id]: _, ...prepared } = s.prepared;
          return { plans: s.plans.filter((p) => p.id !== id), prepared };
        }),
      updatePlan: (id, patch) => set((s) => ({ plans: s.plans.map((p) => (p.id === id ? { ...p, ...patch } : p)) })),
      setPrepared: (id, p) => set((s) => ({ prepared: { ...s.prepared, [id]: p } })),
    }),
    {
      name: "valine.jev",
      version: 1,
      partialize: (s) => ({ enabled: s.enabled, narrate: s.narrate, plans: s.plans, events: s.events.slice(0, 40) }),
    },
  ),
);

/** Recent events for the chat model, one line each. */
export function pulseDigest(max = 8): string[] {
  const ago = (ms: number) => {
    const m = Math.round((Date.now() - ms) / 60_000);
    return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
  };
  return usePulse
    .getState()
    .events.slice(0, max)
    .map((e) => `${ago(e.at)} ${e.symbol} ${e.timeframe}: ${e.text}${e.drawingId ? ` [drawing ${e.drawingId}]` : ""}`);
}
