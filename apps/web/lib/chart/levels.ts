"use client";

import { create } from "zustand";

/**
 * The levels of the order cards on screen, shared with the charts: each open card's wrong-if and
 * target show as lines on the matching chart, and dragging a line or typing in the card moves the
 * other. Cards register while they're open and leave when they're filled, dismissed or unmounted.
 */
export interface CardLevels {
  id: string;
  /** the token's symbol and mint, to match a chart */
  symbol: string;
  mint: string;
  side: "buy" | "sell";
  /** price when the card was quoted */
  entry: number;
  wrongIf: number | null;
  target: number | null;
  /** the agent's suggested wrong-if, drawn as a dotted line until the user sets their own */
  suggestedWrongIf: number | null;
  openedAt: number;
}

interface LevelsState {
  cards: Record<string, CardLevels>;
  open: (c: Omit<CardLevels, "openedAt">) => void;
  close: (id: string) => void;
  set: (id: string, patch: Partial<Pick<CardLevels, "wrongIf" | "target">>) => void;
}

export const useLevels = create<LevelsState>()((set) => ({
  cards: {},
  open: (c) => set((s) => (s.cards[c.id] ? s : { cards: { ...s.cards, [c.id]: { ...c, openedAt: Date.now() } } })),
  close: (id) =>
    set((s) => {
      if (!s.cards[id]) return s;
      const { [id]: _, ...rest } = s.cards;
      return { cards: rest };
    }),
  set: (id, patch) => set((s) => (s.cards[id] ? { cards: { ...s.cards, [id]: { ...s.cards[id]!, ...patch } } } : s)),
}));

/** Rounds a dragged price to five significant figures, so lines land on readable numbers. */
export function snapPrice(p: number): number {
  if (!Number.isFinite(p) || p <= 0) return p;
  const digits = Math.max(0, 5 - Math.floor(Math.log10(p)) - 1);
  return Number(p.toFixed(Math.min(digits, 12)));
}

/**
 * Whether a level is on the right side of the entry: a buy's wrong-if below and target above,
 * a sell's the other way round. A line dragged across the price is refused.
 */
export function sideOk(c: Pick<CardLevels, "side" | "entry">, kind: "wrongIf" | "target", price: number): boolean {
  const below = price < c.entry;
  return kind === "wrongIf" ? (c.side === "buy" ? below : !below) : c.side === "buy" ? !below : below;
}
