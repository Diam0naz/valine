"use client";

// Bar replay: step through past candles with the future hidden, to practise reading a chart
// without knowing what came next. The replay copies the candles when it starts and never fetches.

import { create } from "zustand";
import { CandleFeed } from "./feed";
import { MIN_CONTEXT, startIndex } from "./signals";
import type { Candle, CandleProvider } from "./types";

const NONE: CandleProvider = {
  name: "replay",
  getCandles: async () => [],
  subscribeCandles: () => () => {},
  subscribeStatus: (cb) => (cb("live"), () => {}),
};

export class ReplayFeed extends CandleFeed {
  private all: Candle[];
  /** index of the last bar shown */
  cursor: number;

  constructor(source: CandleFeed, startTime: number) {
    super(NONE, source.symbol, source.timeframe);
    this.all = source.candles.slice();
    this.cursor = startIndex(this.all, startTime);
    this.candles = this.all.slice(0, this.cursor + 1);
  }

  /** how many bars are still hidden */
  get ahead(): number {
    return this.all.length - 1 - this.cursor;
  }

  get at(): number {
    return this.all[this.cursor]?.time ?? 0;
  }

  /** Show `n` more bars (negative steps back). Returns false at either end. */
  step(n = 1): boolean {
    const next = Math.max(MIN_CONTEXT - 1, Math.min(this.all.length - 1, this.cursor + n));
    if (next === this.cursor) return false;
    const forwardOne = next === this.cursor + 1;
    this.cursor = next;
    if (forwardOne) {
      this.candles.push(this.all[next]!);
      this.emit("live");
    } else {
      this.candles = this.all.slice(0, next + 1);
      this.emit("history");
    }
    return true;
  }

  override async start() {
    this.emit("history");
  }
  override async loadOlder() {}
  override dispose() {}
}

interface ReplayState {
  /** the pane waiting for the user to pick a start bar */
  picking: number | null;
  /** running replays, by pane */
  replays: Record<number, ReplayFeed>;
  setPicking: (i: number | null) => void;
  begin: (i: number, source: CandleFeed, time: number) => void;
  end: (i: number) => void;
}

/** Replays aren't saved: one ends with the page, or when its pane shows another chart. */
export const useReplay = create<ReplayState>((set) => ({
  picking: null,
  replays: {},
  setPicking: (picking) => set({ picking }),
  begin: (i, source, time) => set((s) => ({ picking: null, replays: { ...s.replays, [i]: new ReplayFeed(source, time) } })),
  end: (i) =>
    set((s) => {
      const { [i]: _gone, ...rest } = s.replays;
      return { replays: rest };
    }),
}));
