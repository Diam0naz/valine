"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Prepared } from "@/components/watchers";
import type { CustomSpec, RuleSpec } from "./rules";
import { addToLog, type LogEntry } from "./log";

/** A finished lab run, for the history list and the coach's lessons. */
export interface LabRun {
  at: number;
  /** preset id, or "custom" */
  rule: string;
  name: string;
  token: string;
  costMultiplier: number;
  safetySwitch: boolean;
  unseenCalmar: number | null;
  unseenDays: number;
}

/** A rule running live: Pulse checks it daily and prepares a card when its target changes. */
export interface LiveRule {
  id: string;
  spec: RuleSpec;
  name: string;
  token: string;
  mint?: string;
  /** Dollars for the whole strategy: the rule's 0..100% target is a share of this. */
  budgetUsd: number;
  /** The rule's target at the last check, 0..1; null before the first. */
  target: number | null;
  /** three averages only: the averages at the last check */
  levels?: Record<string, number | null>;
  lastClose?: number;
  checkedAt: number | null;
  /** The card waiting for the user, if the target changed. */
  prepared?: Prepared;
  note?: string;
}

interface LabState {
  runs: LabRun[];
  live: LiveRule[];
  /** the user's own rules, built in the lab */
  saved: CustomSpec[];
  /** every distinct rule variant tested on this device (lib/lab/luck variantKey), for the luck check */
  trials: string[];
  addTrials: (keys: string[]) => void;
  /** the strategy log: every idea tested, what became of it and why (lib/lab/log) */
  log: LogEntry[];
  logIdea: (e: LogEntry) => void;
  setLogNote: (key: string, note: string) => void;
  removeLog: (key: string) => void;
  addRun: (r: LabRun) => void;
  addLive: (r: LiveRule) => void;
  updateLive: (id: string, patch: Partial<LiveRule>) => void;
  removeLive: (id: string) => void;
  saveCustom: (c: CustomSpec) => void;
  removeCustom: (name: string) => void;
}

export const useLab = create<LabState>()(
  persist(
    (set) => ({
      runs: [],
      live: [],
      saved: [],
      trials: [],
      log: [],
      logIdea: (e) => set((s) => ({ log: addToLog(s.log, e) })),
      setLogNote: (key, note) => set((s) => ({ log: s.log.map((x) => (x.key === key ? { ...x, note: note.slice(0, 280) || undefined } : x)) })),
      removeLog: (key) => set((s) => ({ log: s.log.filter((x) => x.key !== key) })),
      addTrials: (keys) =>
        set((s) => {
          const add = keys.filter((k) => !s.trials.includes(k));
          return add.length ? { trials: [...s.trials, ...add].slice(-2000) } : {};
        }),
      addRun: (r) => set((s) => ({ runs: [r, ...s.runs].slice(0, 50) })),
      addLive: (r) => set((s) => ({ live: [...s.live.filter((x) => x.token !== r.token || x.name !== r.name), r].slice(-8) })),
      updateLive: (id, patch) => set((s) => ({ live: s.live.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
      removeLive: (id) => set((s) => ({ live: s.live.filter((x) => x.id !== id) })),
      saveCustom: (c) => set((s) => ({ saved: [c, ...s.saved.filter((x) => x.name !== c.name)].slice(0, 12) })),
      removeCustom: (name) => set((s) => ({ saved: s.saved.filter((x) => x.name !== name) })),
    }),
    {
      name: "valine.lab",
      version: 2,
      // A prepared card holds a quote that goes stale; don't keep it across reloads.
      partialize: (s) => ({ runs: s.runs, saved: s.saved, trials: s.trials, log: s.log, live: s.live.map(({ prepared: _p, ...rest }) => rest) }),
      // Version 1 only knew the three-average rule, counted in steps of a third.
      migrate: (old, version) => {
        const o = (old ?? {}) as { runs?: LabRun[]; live?: Record<string, unknown>[]; saved?: CustomSpec[] };
        if (version < 2) {
          o.live = (o.live ?? []).map((r) => ({
            ...r,
            spec: { kind: "preset", id: "three_averages", params: { a: 50, b: 150, c: 200 } },
            name: "Three averages (50/150/200)",
            target: typeof r.step === "number" ? r.step / 3 : null,
          }));
          o.runs = (o.runs ?? []).map((r) => ({ ...r, name: r.name ?? r.rule }));
        }
        return { runs: o.runs ?? [], live: (o.live ?? []) as unknown as LiveRule[], saved: o.saved ?? [], trials: [], log: [] };
      },
    },
  ),
);
