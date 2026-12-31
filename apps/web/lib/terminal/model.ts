// The terminal as both the user and the agent see it: chart grid, panes, drawings, watchlist and
// windows. Pure and shared: the browser keeps this state; the server validates what the agent
// asks to change and what the browser reports. No React, no DOM.
import { parseStudy, studyLabel, type Study } from "../chart/analysis.ts";
import { TIMEFRAMES, type Timeframe } from "../chart/types.ts";
import { parseChartStyle, type ChartStyle } from "../chart/styles.ts";

/* -------------------------------------------------------------- layout */

export const LAYOUTS = ["1", "2h", "2v", "4"] as const;
export type Layout = (typeof LAYOUTS)[number];
export const LAYOUT_PANES: Record<Layout, number> = { "1": 1, "2h": 2, "2v": 2, "4": 4 };
export const MAX_PANES = 4;

/** Where a pane's candles come from: Binance's USDT pair, or the token's main on-chain pool. */
export type Source = "binance" | "onchain";

/** Price axis: linear, or log (equal % moves take equal height). A compare overlay switches it to %. */
export type Scale = "linear" | "log";

export interface PaneSpec {
  symbol: string;
  /** Solana mint, needed for on-chain candles. */
  mint?: string;
  source: Source;
  timeframe: Timeframe;
  studies: Study[];
  scale?: Scale;
  /** Another token drawn over this one, both as % change from the left edge of the view. */
  compare?: string;
  /** How the price is drawn; candles when unset. */
  style?: ChartStyle;
}

export const WINDOWS = ["left", "activity", "chat"] as const;
export type WindowId = (typeof WINDOWS)[number];
export const LEFT_TABS = ["feed", "attention", "watchlist"] as const;
export type LeftTab = (typeof LEFT_TABS)[number];
export const ACTIVITY_TABS = ["pulse", "coach", "lab", "portfolio", "yield", "watchers", "journal"] as const;
export type ActivityTab = (typeof ACTIVITY_TABS)[number];

/* ------------------------------------------------------------ drawings */

export const DRAWING_TOOLS = ["trendline", "ray", "hline", "vline", "rect", "fib", "text", "measure", "pen"] as const;
export type DrawingTool = (typeof DRAWING_TOOLS)[number];
/** Tools the agent may use. Freehand and measure are for people. */
export const AGENT_TOOLS = ["trendline", "ray", "hline", "vline", "rect", "fib", "text"] as const;
export type Author = "you" | "agent";
export type Dash = "solid" | "dashed" | "dotted";

/** Anchor points each tool needs; the pen takes as many as the stroke has. */
export const POINTS_REQUIRED: Record<Exclude<DrawingTool, "pen">, number> = {
  trendline: 2,
  ray: 2,
  hline: 1,
  vline: 1,
  rect: 2,
  fib: 2,
  text: 1,
  measure: 2,
};

export interface DrawingPoint {
  /** unix seconds */
  time: number;
  price: number;
}

export interface Drawing {
  id: string;
  tool: DrawingTool;
  points: DrawingPoint[];
  color: string;
  width: number;
  dash: Dash;
  /** Text tool body, or a short label on lines and zones. */
  text?: string;
  author: Author;
}

export const USER_COLOR = "#e8e8e8";
/** The agent draws in amber so its work is easy to tell apart. */
export const AGENT_COLOR = "#ffaf41";
export const LEVEL_COLORS: Record<string, string> = {
  support: "#4cc38a",
  resistance: "#ef5f67",
  target: "#ffaf41",
  invalidation: "#e8c35a",
  entry: "#7aa2f7",
};
export const MAX_DRAWINGS_PER_CHART = 60;
export const MAX_PEN_POINTS = 400;

/** Drawings belong to a token, not a pane: the same SOL lines show in every SOL pane. */
export const chartKey = (symbol: string) => symbol.trim().toUpperCase();

/* --------------------------------------------- what the agent can see */

export interface DrawingSummary {
  id: string;
  tool: DrawingTool;
  author: Author;
  /** For pens: the first and last point only. */
  points: DrawingPoint[];
  text?: string;
}

export interface PaneView {
  pane: number;
  symbol: string;
  mint?: string;
  source: Source;
  timeframe: Timeframe;
  indicators: string[];
  drawings: DrawingSummary[];
  scale?: Scale;
  compare?: string;
  style?: ChartStyle;
}

/** Snapshot of the terminal sent with every chat message. */
export interface TerminalView {
  layout: Layout;
  activePane: number;
  /** Only the panes the layout shows. */
  panes: PaneView[];
  watchlist: string[];
  open: Record<WindowId, boolean>;
  leftTab: LeftTab;
  activityTab: ActivityTab;
}

export function summarizeDrawing(d: Drawing): DrawingSummary {
  const points = d.tool === "pen" && d.points.length > 2 ? [d.points[0]!, d.points[d.points.length - 1]!] : d.points;
  return { id: d.id, tool: d.tool, author: d.author, points, ...(d.text ? { text: d.text } : {}) };
}

/* --------------------------------------------- what the agent can do */

/** A new drawing from the agent; the browser stores it under the pane's token. */
export type AgentDrawing = Drawing & { author: "agent" };

export type TerminalAction =
  | {
      type: "pane";
      pane: number;
      symbol?: string;
      mint?: string;
      source?: Source;
      timeframe?: Timeframe;
      /** Remove the agent's drawings and all indicators on this pane's token first. */
      clear?: boolean;
      studies?: Study[];
      removeStudies?: string[];
      scale?: Scale;
      /** a symbol to overlay, or null to remove the overlay */
      compare?: string | null;
      style?: ChartStyle;
    }
  | { type: "draw"; pane: number; drawings: AgentDrawing[] }
  | { type: "erase"; pane: number; ids?: string[]; author?: Author | "all" }
  | {
      type: "layout";
      layout?: Layout;
      panes?: { pane: number; symbol: string; mint?: string; timeframe?: Timeframe }[];
      activePane?: number;
    }
  | { type: "watchlist"; add?: string[]; remove?: string[] }
  /** Build a portfolio plan in the Portfolio tab for the user to review and sign (never executes). */
  | { type: "portfolio"; plan: "exit" | "rebalance"; sharePct?: number; symbols?: string[]; preset?: "defensive" | "balanced" | "aggressive" }
  | { type: "view"; open?: Partial<Record<WindowId, boolean>>; leftTab?: LeftTab; activityTab?: ActivityTab };

/* ------------------------------------------------------------ parsing */

const SYMBOL_RE = /^[A-Z0-9$._-]{1,15}$/;
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);
const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined => list.find((x) => x === v);

export const parseTimeframe = (v: unknown): Timeframe | undefined => pick(TIMEFRAMES, v);
export const parseLayout = (v: unknown): Layout | undefined => pick(LAYOUTS, v);

export function parseSymbol(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().toUpperCase().replace(/\/?USDT?$/, "");
  return SYMBOL_RE.test(s) ? s : undefined;
}

export const parseMint = (v: unknown): string | undefined => (typeof v === "string" && MINT_RE.test(v.trim()) ? v.trim() : undefined);

export function parsePane(v: unknown, max = MAX_PANES): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < max ? n : undefined;
}

/** Unix seconds from unix seconds, unix milliseconds, or an ISO date string. */
export function parseTime(v: unknown): number | undefined {
  if (typeof v === "string" && v.trim() !== "" && Number.isNaN(Number(v))) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const s = n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  // 2015 .. 2100: anything else is not a candle time
  return s > 1_420_000_000 && s < 4_102_444_800 ? s : undefined;
}

function parsePoint(v: unknown): DrawingPoint | null {
  const o = obj(v);
  const time = parseTime(o.time);
  const price = Number(o.price);
  return time !== undefined && Number.isFinite(price) && price > 0 ? { time, price } : null;
}

const hexColor = (v: unknown) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);

let seq = 0;
/** Ids the agent can refer back to; unique enough within one browser. */
export function newDrawingId(prefix: "a" | "u"): string {
  seq = (seq + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/**
 * One drawing the agent asked for. Lines that only need a price (hline) accept `price` instead of
 * points, and a vline accepts `time`. Returns why it was refused, for the model to read.
 */
export function parseAgentDrawing(raw: unknown): AgentDrawing | { error: string } {
  const o = obj(raw);
  const tool = pick(AGENT_TOOLS, o.tool);
  if (!tool) return { error: `Unknown tool ${JSON.stringify(o.tool)}; use one of ${AGENT_TOOLS.join(", ")}.` };
  let points = arr(o.points, 3).map(parsePoint).filter((p): p is DrawingPoint => p !== null);
  if (tool === "hline" && points.length === 0 && Number(o.price) > 0) {
    points = [{ time: Math.floor(Date.now() / 1000), price: Number(o.price) }];
  }
  if (tool === "vline" && points.length === 0) {
    const time = parseTime(o.time);
    if (time !== undefined) points = [{ time, price: 1 }];
  }
  const need = POINTS_REQUIRED[tool];
  if (points.length < need) return { error: `${tool} needs ${need} point(s) of { time, price }.` };
  const kind = typeof o.kind === "string" && LEVEL_COLORS[o.kind] ? o.kind : "";
  const text =
    (typeof o.text === "string" && o.text.trim().slice(0, 40)) ||
    (typeof o.label === "string" && o.label.trim().slice(0, 40)) ||
    (tool === "hline" || tool === "rect" ? kind : "");
  if (tool === "text" && !text) return { error: "text needs a text." };
  const kindColor = typeof o.kind === "string" ? LEVEL_COLORS[o.kind] : undefined;
  return {
    id: newDrawingId("a"),
    tool,
    points: points.slice(0, need),
    color: hexColor(o.color) ?? kindColor ?? AGENT_COLOR,
    width: tool === "rect" ? 1 : 1.5,
    dash: pick(["solid", "dashed", "dotted"] as const, o.dash) ?? (tool === "hline" ? "dashed" : "solid"),
    ...(text ? { text } : {}),
    author: "agent",
  };
}

export function parseStudies(v: unknown, max = 8): Study[] {
  return arr(v, max)
    .map(parseStudy)
    .filter((s): s is Study => s !== null);
}

/** The browser's snapshot, trimmed and validated before the model sees it. */
export function parseTerminalView(input: unknown): TerminalView | null {
  const o = obj(input);
  const layout = parseLayout(o.layout);
  if (!layout) return null;
  const panes: PaneView[] = [];
  for (const raw of arr(o.panes, MAX_PANES)) {
    const p = obj(raw);
    const pane = parsePane(p.pane);
    const symbol = parseSymbol(p.symbol);
    const timeframe = parseTimeframe(p.timeframe);
    if (pane === undefined || !symbol || !timeframe) continue;
    const drawings: DrawingSummary[] = [];
    for (const d of arr(p.drawings, MAX_DRAWINGS_PER_CHART)) {
      const dd = obj(d);
      const tool = pick(DRAWING_TOOLS, dd.tool);
      const author = pick(["you", "agent"] as const, dd.author);
      if (!tool || !author || typeof dd.id !== "string") continue;
      const points = arr(dd.points, 3).map(parsePoint).filter((x): x is DrawingPoint => x !== null);
      drawings.push({
        id: dd.id.slice(0, 40),
        tool,
        author,
        points,
        ...(typeof dd.text === "string" && dd.text ? { text: dd.text.slice(0, 40) } : {}),
      });
    }
    panes.push({
      pane,
      symbol,
      ...(parseMint(p.mint) ? { mint: parseMint(p.mint) } : {}),
      source: p.source === "onchain" ? "onchain" : "binance",
      timeframe,
      indicators: arr(p.indicators, 8).filter((s): s is string => typeof s === "string").map((s) => s.slice(0, 24)),
      drawings,
      ...(p.scale === "log" ? { scale: "log" as const } : {}),
      ...(parseSymbol(p.compare) ? { compare: parseSymbol(p.compare) } : {}),
      ...(parseChartStyle(p.style) && p.style !== "candles" ? { style: parseChartStyle(p.style) } : {}),
    });
  }
  if (panes.length === 0) return null;
  const open = obj(o.open);
  return {
    layout,
    activePane: parsePane(o.activePane, panes.length) ?? 0,
    panes,
    watchlist: arr(o.watchlist, 40).map(parseSymbol).filter((s): s is string => !!s),
    open: { left: open.left !== false, activity: open.activity !== false, chat: true },
    leftTab: o.leftTab === "watchlist" ? "watchlist" : "feed",
    activityTab: pick(ACTIVITY_TABS, o.activityTab) ?? "pulse",
  };
}

/** One line per pane for the model: what's on screen, compactly. */
export function describeTerminal(t: TerminalView): string {
  const panes = t.panes
    .map((p) => {
      const mine = p.drawings.filter((d) => d.author === "you").length;
      const agent = p.drawings.length - mine;
      const bits = [
        `pane ${p.pane}${p.pane === t.activePane ? " (active)" : ""}: ${p.symbol}${p.source === "onchain" ? " on-chain" : "/USDT"} ${p.timeframe}`,
        p.indicators.length ? `indicators ${p.indicators.join(", ")}` : "",
        p.compare ? `compared with ${p.compare} (% scale)` : p.scale === "log" ? "log scale" : "",
        p.style ? `drawn as ${p.style}` : "",
        p.drawings.length ? `drawings: ${mine} by user, ${agent} by you` : "",
      ].filter(Boolean);
      return bits.join(", ");
    })
    .join("; ");
  return `[Terminal: layout ${t.layout}; ${panes}. Watchlist: ${t.watchlist.join(", ") || "empty"}.]`;
}

export { studyLabel };
