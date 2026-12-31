"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { addNote, type MemoryNote } from "./graph";

/** One chat turn as kept on the device: the words only. Cards and pictures are for the moment. */
export interface SavedTurn {
  role: "user" | "assistant";
  content: string;
  model?: string;
}

/** Turns kept across reloads. */
export const SAVED_TURNS = 30;

interface MemoryState {
  /** notes in the trader's own words, saved through the chat */
  notes: MemoryNote[];
  /** the recent conversation, so a reload doesn't wipe it */
  turns: SavedTurn[];
  addNotes: (n: MemoryNote[]) => void;
  removeNote: (id: string) => void;
  clearNotes: () => void;
  setTurns: (t: SavedTurn[]) => void;
}

export const useMemory = create<MemoryState>()(
  persist(
    (set) => ({
      notes: [],
      turns: [],
      addNotes: (add) => set((s) => ({ notes: add.reduce((list, n) => addNote(list, n), s.notes) })),
      removeNote: (id) => set((s) => ({ notes: s.notes.filter((n) => n.id !== id) })),
      clearNotes: () => set({ notes: [] }),
      setTurns: (t) => set({ turns: t.slice(-SAVED_TURNS) }),
    }),
    { name: "valine.memory", version: 1 },
  ),
);
