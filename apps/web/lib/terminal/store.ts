"use client";

import { preparePlan } from "@/lib/portfolio/prepare";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { studyKey, studyLabel, type Study } from "@/lib/chart/analysis";
import { MAX_STUDIES } from "@/lib/chart/actions";
import type { Timeframe } from "@/lib/chart/types";
import {
  chartKey,
  LAYOUT_PANES,
  MAX_DRAWINGS_PER_CHART,
  MAX_PANES,
  summarizeDrawing,
  type ActivityTab,
  type Author,
  type Drawing,
  type DrawingTool,
  type Layout,
  type LeftTab,
  type PaneSpec,
  type TerminalAction,
  type TerminalView,
  type WindowId,
} from "./model";

/** The eraser is a mode, not a drawing. */
export type Tool = DrawingTool | "eraser";

const DEFAULT_PANES: PaneSpec[] = [
  { symbol: "SOL", source: "binance", timeframe: "1h", studies: [] },
  { symbol: "JUP", source: "binance", timeframe: "1h", studies: [] },
  { symbol: "BONK", source: "binance", timeframe: "1h", studies: [] },
  { symbol: "WIF", source: "binance", timeframe: "1h", studies: [] },
];
export const DEFAULT_WATCHLIST = ["SOL", "JUP", "JTO", "PYTH", "BONK", "WIF", "RAY", "ORCA", "RENDER", "W", "TNSR", "HNT"];
const HISTORY_LIMIT = 80;

type History = { key: string; drawings: Drawing[] }[];

interface TerminalState {
  layout: Layout;
  panes: PaneSpec[];
  activePane: number;
  watchlist: string[];
  leftTab: LeftTab;
  activityTab: ActivityTab;
  /** Windows the menubar shows as open. The Terminal component collapses/expands to match. */
  open: Record<WindowId, boolean>;
  /** Drawings by token (chartKey). */
  drawings: Record<string, Drawing[]>;
  tool: Tool | null;
  /** Keep the tool after finishing a drawing (double-click a tool to lock it). */
  toolLocked: boolean;
  selectedId: string | null;
  past: History;
  future: History;

  setLayout: (l: Layout) => void;
  setActivePane: (i: number) => void;
  setPane: (i: number, patch: Partial<PaneSpec>) => void;
  /** Point a pane at a token: resets source, keeps the timeframe. */
  showToken: (i: number, symbol: string, mint?: string) => void;
  setWatchlist: (list: string[]) => void;
  setLeftTab: (t: LeftTab) => void;
  setActivityTab: (t: ActivityTab) => void;
  setOpen: (id: WindowId, open: boolean) => void;

  setTool: (t: Tool | null, locked?: boolean) => void;
  select: (id: string | null) => void;
  addDrawing: (key: string, d: Drawing) => void;
  updateDrawing: (key: string, id: string, patch: Partial<Drawing>, record?: boolean) => void;
  removeDrawings: (key: string, ids: string[]) => void;
  clearDrawings: (key: string, author: Author | "all") => void;
  /** Snapshot before a live edit (drag), so undo restores the pre-drag state. */
  checkpoint: (key: string) => void;
  undo: (key: string) => void;
  redo: (key: string) => void;

  /** Apply the agent's changes, in order. */
  apply: (actions: TerminalAction[]) => void;
}

const paneCount = (l: Layout) => LAYOUT_PANES[l];

function withHistory(s: TerminalState, key: string): Pick<TerminalState, "past" | "future"> {
  return { past: [...s.past.slice(-(HISTORY_LIMIT - 1)), { key, drawings: s.drawings[key] ?? [] }], future: [] };
}

function mergeStudies(cur: Study[], add: Study[]): Study[] {
  const next = [...cur];
  for (const s of add) if (!next.some((n) => studyKey(n) === studyKey(s))) next.push(s);
  return next.slice(-MAX_STUDIES);
}

export const useTerminal = create<TerminalState>()(
  persist(
    (set, get) => ({
      layout: "1",
      panes: DEFAULT_PANES,
      activePane: 0,
      watchlist: DEFAULT_WATCHLIST,
      leftTab: "feed",
      activityTab: "pulse",
      open: { left: true, activity: true, chat: true },
      drawings: {},
      tool: null,
      toolLocked: false,
      selectedId: null,
      past: [],
      future: [],

      setLayout: (layout) => set((s) => ({ layout, activePane: Math.min(s.activePane, paneCount(layout) - 1) })),
      setActivePane: (i) => set((s) => (i >= 0 && i < paneCount(s.layout) ? { activePane: i } : {})),
      setPane: (i, patch) => set((s) => ({ panes: s.panes.map((p, j) => (j === i ? { ...p, ...patch } : p)) })),
      showToken: (i, symbol, mint) =>
        set((s) => ({
          panes: s.panes.map((p, j) =>
            j === i
              ? {
                  ...p,
                  symbol: symbol.toUpperCase(),
                  mint,
                  // Try Binance first unless we only know the token by its mint; the pane falls
                  // back to on-chain candles when Binance has no market.
                  source: "binance",
                  studies: p.symbol === symbol.toUpperCase() ? p.studies : [],
                }
              : p,
          ),
        })),
      setWatchlist: (watchlist) => set({ watchlist }),
      setLeftTab: (leftTab) => set({ leftTab }),
      setActivityTab: (activityTab) => set({ activityTab }),
      setOpen: (id, v) => set((s) => (s.open[id] === v ? {} : { open: { ...s.open, [id]: v } })),

      setTool: (tool, locked = false) => set({ tool, toolLocked: tool ? locked : false, selectedId: null }),
      select: (selectedId) => set({ selectedId }),
      addDrawing: (key, d) =>
        set((s) => ({
          ...withHistory(s, key),
          drawings: { ...s.drawings, [key]: [...(s.drawings[key] ?? []), d].slice(-MAX_DRAWINGS_PER_CHART) },
          selectedId: d.tool === "pen" ? s.selectedId : d.id,
          tool: s.toolLocked || d.tool === "pen" ? s.tool : null,
        })),
      updateDrawing: (key, id, patch, record = true) =>
        set((s) => ({
          ...(record ? withHistory(s, key) : {}),
          drawings: { ...s.drawings, [key]: (s.drawings[key] ?? []).map((d) => (d.id === id ? { ...d, ...patch } : d)) },
        })),
      removeDrawings: (key, ids) =>
        set((s) => {
          const list = s.drawings[key] ?? [];
          if (!list.some((d) => ids.includes(d.id))) return {};
          return {
            ...withHistory(s, key),
            drawings: { ...s.drawings, [key]: list.filter((d) => !ids.includes(d.id)) },
            selectedId: s.selectedId && ids.includes(s.selectedId) ? null : s.selectedId,
          };
        }),
      clearDrawings: (key, author) =>
        set((s) => {
          const list = s.drawings[key] ?? [];
          const keep = author === "all" ? [] : list.filter((d) => d.author !== author);
          if (keep.length === list.length) return {};
          return { ...withHistory(s, key), drawings: { ...s.drawings, [key]: keep }, selectedId: null };
        }),
      checkpoint: (key) => set((s) => withHistory(s, key)),
      undo: (key) =>
        set((s) => {
          const i = s.past.findLastIndex((h) => h.key === key);
          if (i < 0) return {};
          return {
            past: [...s.past.slice(0, i), ...s.past.slice(i + 1)],
            future: [...s.future, { key, drawings: s.drawings[key] ?? [] }],
            drawings: { ...s.drawings, [key]: s.past[i]!.drawings },
            selectedId: null,
          };
        }),
      redo: (key) =>
        set((s) => {
          const i = s.future.findLastIndex((h) => h.key === key);
          if (i < 0) return {};
          return {
            future: [...s.future.slice(0, i), ...s.future.slice(i + 1)],
            past: [...s.past, { key, drawings: s.drawings[key] ?? [] }],
            drawings: { ...s.drawings, [key]: s.future[i]!.drawings },
            selectedId: null,
          };
        }),

      apply: (actions) => {
        for (const a of actions) {
          const s = get();
          const paneIndex = (p: number) => Math.min(Math.max(0, p), MAX_PANES - 1);
          switch (a.type) {
            case "layout": {
              if (a.layout) get().setLayout(a.layout);
              for (const p of a.panes ?? []) {
                const i = paneIndex(p.pane);
                get().showToken(i, p.symbol, p.mint);
                if (p.timeframe) get().setPane(i, { timeframe: p.timeframe });
              }
              // Showing more panes than the layout holds widens it.
              const highest = Math.max(-1, ...(a.panes ?? []).map((p) => p.pane));
              if (highest >= paneCount(get().layout)) get().setLayout(highest >= 2 ? "4" : "2h");
              if (a.activePane !== undefined) get().setActivePane(a.activePane);
              break;
            }
            case "pane": {
              const i = paneIndex(a.pane);
              if (i >= paneCount(s.layout)) get().setLayout(i >= 2 ? "4" : "2h");
              if (a.symbol) get().showToken(i, a.symbol, a.mint);
              const pane = get().panes[i]!;
              const key = chartKey(pane.symbol);
              if (a.clear) {
                get().clearDrawings(key, "agent");
                get().setPane(i, { studies: [] });
              }
              const patch: Partial<PaneSpec> = {};
              if (a.timeframe) patch.timeframe = a.timeframe as Timeframe;
              if (a.source) patch.source = a.source;
              let studies = a.clear ? [] : get().panes[i]!.studies;
              if (a.removeStudies?.length) studies = studies.filter((st) => !a.removeStudies!.includes(studyLabel(st)));
              if (a.studies?.length) studies = mergeStudies(studies, a.studies);
              patch.studies = studies;
              if (a.scale) patch.scale = a.scale;
              if (a.compare !== undefined) patch.compare = a.compare ?? undefined;
              if (a.style) patch.style = a.style === "candles" ? undefined : a.style;
              get().setPane(i, patch);
              get().setActivePane(i);
              break;
            }
            case "draw": {
              const key = chartKey(get().panes[paneIndex(a.pane)]!.symbol);
              set((st) => ({
                ...withHistory(st, key),
                drawings: { ...st.drawings, [key]: [...(st.drawings[key] ?? []), ...a.drawings].slice(-MAX_DRAWINGS_PER_CHART) },
              }));
              break;
            }
            case "erase": {
              const key = chartKey(get().panes[paneIndex(a.pane)]!.symbol);
              if (a.ids?.length) get().removeDrawings(key, a.ids);
              else if (a.author) get().clearDrawings(key, a.author);
              break;
            }
            case "watchlist": {
              let list = [...get().watchlist];
              for (const r of a.remove ?? []) list = list.filter((x) => x !== r);
              for (const add of a.add ?? []) if (!list.includes(add)) list.push(add);
              set({ watchlist: list });
              break;
            }
            case "portfolio": {
              preparePlan(a);
              get().setOpen("activity", true);
              set({ activityTab: "portfolio" });
              break;
            }
            case "view": {
              for (const [id, v] of Object.entries(a.open ?? {})) get().setOpen(id as WindowId, !!v);
              if (a.leftTab) set({ leftTab: a.leftTab });
              if (a.activityTab) set({ activityTab: a.activityTab });
              break;
            }
          }
        }
      },
    }),
    {
      name: "valine.terminal",
      version: 1,
      partialize: (s) => ({
        layout: s.layout,
        panes: s.panes,
        activePane: s.activePane,
        watchlist: s.watchlist,
        leftTab: s.leftTab,
        activityTab: s.activityTab,
        drawings: s.drawings,
      }),
    },
  ),
);

/** What the agent sees: the visible panes with their drawings, plus the rest of the desk. */
export function terminalSnapshot(): TerminalView {
  const s = useTerminal.getState();
  const n = paneCount(s.layout);
  return {
    layout: s.layout,
    activePane: s.activePane,
    panes: s.panes.slice(0, n).map((p, pane) => ({
      pane,
      symbol: p.symbol,
      ...(p.mint ? { mint: p.mint } : {}),
      source: p.source,
      timeframe: p.timeframe,
      indicators: p.studies.map(studyLabel),
      drawings: (s.drawings[chartKey(p.symbol)] ?? []).map(summarizeDrawing),
      ...(p.scale === "log" ? { scale: "log" as const } : {}),
      ...(p.compare ? { compare: p.compare } : {}),
      ...(p.style ? { style: p.style } : {}),
    })),
    watchlist: s.watchlist,
    open: s.open,
    leftTab: s.leftTab,
    activityTab: s.activityTab,
  };
}
