"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_PROTECT, PRESETS, type Danger, type Holding, type Plan, type PortfolioView, type ProtectSettings, type Sample, type Targets } from "./model";

export interface Snapshot {
  at: number;
  /** wallet: the connected wallet's holdings on `cluster`; paper: positions from paper fills */
  source: "wallet" | "paper";
  /** the network the wallet holdings were read on */
  cluster?: "devnet" | "mainnet";
  /** wallet holdings with no price (Devnet test tokens), listed but not counted */
  unpriced?: Holding[];
  holdings: Holding[];
  total: number;
  /** average entry per mint, from the journal */
  entries: Record<string, number>;
}

interface PortfolioState {
  /** what the Portfolio shows; auto: paper on Devnet, the wallet on Mainnet */
  view: PortfolioView | "auto";
  targets: Targets;
  preset: keyof typeof PRESETS | "custom";
  protect: ProtectSettings;
  /** Pulse's protection watch on/off */
  protectOn: boolean;
  /** portfolio value, one sample per 5 min, 48h */
  value: Sample[];
  /** SOL price, one sample per minute, 3h */
  sol: Sample[];
  snapshot: Snapshot | null;
  /** what the paper account's open positions are worth now (stables aside) */
  paperPositions: number | null;
  /** live dangers right now */
  dangers: Danger[];
  /** A plan waiting in the Portfolio tab (prepared by Pulse on an alert, or by a command). */
  pending: (Plan & { why: string; at: number }) | null;

  setView: (v: PortfolioView | "auto") => void;
  setPreset: (p: keyof typeof PRESETS) => void;
  setTargets: (t: Targets) => void;
  setProtect: (p: Partial<ProtectSettings>) => void;
  setProtectOn: (on: boolean) => void;
  setSnapshot: (s: Snapshot) => void;
  setPaperPositions: (usd: number) => void;
  addSamples: (value: number | null, sol: number | null, at: number) => void;
  setDangers: (d: Danger[]) => void;
  setPending: (p: PortfolioState["pending"]) => void;
}

const VALUE_EVERY = 5 * 60_000;
const VALUE_KEEP = 48 * 3_600_000;
const SOL_KEEP = 3 * 3_600_000;

export const usePortfolio = create<PortfolioState>()(
  persist(
    (set) => ({
      view: "auto",
      targets: PRESETS.balanced,
      preset: "balanced",
      protect: DEFAULT_PROTECT,
      protectOn: true,
      value: [],
      sol: [],
      snapshot: null,
      paperPositions: null,
      dangers: [],
      pending: null,
      // A new view starts its value history over: a paper line and a wallet line aren't one series.
      setView: (view) => set((s) => (s.view === view ? s : { view, value: [], dangers: [] })),
      setPreset: (preset) => set({ preset, targets: PRESETS[preset] }),
      setTargets: (targets) => set({ targets, preset: "custom" }),
      setProtect: (p) => set((s) => ({ protect: { ...s.protect, ...p } })),
      setProtectOn: (protectOn) => set({ protectOn }),
      setSnapshot: (snapshot) => set({ snapshot }),
      setPaperPositions: (paperPositions) => set({ paperPositions }),
      addSamples: (v, p, at) =>
        set((s) => {
          let value = s.value.filter((x) => at - x.at <= VALUE_KEEP);
          // Keep one sample per 5 minutes, but always the latest (the newest replaces a recent one).
          if (v !== null && v > 0) {
            const last = value.at(-1);
            if (last && at - last.at < VALUE_EVERY && value.length > 1 && at - value.at(-2)!.at < VALUE_EVERY) value = value.slice(0, -1);
            value = [...value, { at, usd: v }];
          }
          const sol = p !== null && p > 0 ? [...s.sol.filter((x) => at - x.at <= SOL_KEEP), { at, usd: p }] : s.sol;
          return { value, sol };
        }),
      setDangers: (dangers) => set({ dangers }),
      setPending: (pending) => set({ pending }),
    }),
    {
      name: "valine.portfolio",
      version: 1,
      partialize: (s) => ({ view: s.view, targets: s.targets, preset: s.preset, protect: s.protect, protectOn: s.protectOn, value: s.value, sol: s.sol }),
    },
  ),
);
