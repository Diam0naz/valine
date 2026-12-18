"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { trackRecords, type PaperSignal, type TrackRecord } from "./record";

interface RecordState {
  /** waiting for their horizon bar */
  open: PaperSignal[];
  /** settled, oldest first */
  settled: PaperSignal[];
  add: (p: PaperSignal[]) => void;
  /** results by id; ids mapped to null are dropped unsettled (no data) */
  resolve: (results: Record<string, number | null>) => void;
}

export const useRecord = create<RecordState>()(
  persist(
    (set) => ({
      open: [],
      settled: [],
      add: (p) => set((s) => ({ open: [...s.open.filter((x) => !p.some((n) => n.id === x.id)), ...p].slice(-300) })),
      resolve: (results) =>
        set((s) => {
          const done = s.open.filter((p) => p.id in results);
          return {
            open: s.open.filter((p) => !(p.id in results)),
            settled: [...s.settled, ...done.filter((p) => results[p.id] !== null).map((p) => ({ ...p, result: results[p.id]! }))].slice(-600),
          };
        }),
    }),
    { name: "valine.pulse.record", version: 1 },
  ),
);

/** The current track record per kind of signal (cheap: a few hundred rows). */
export const currentRecords = (): Record<string, TrackRecord> => trackRecords(useRecord.getState().settled);
