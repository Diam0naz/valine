// What the chat knows about the chart beside it, and what it can do to that chart. Shared by the
// server (tools) and the browser (applying actions).
import { parseStudy, type Study } from "./analysis.ts";
import { TIMEFRAMES, type Timeframe } from "./types";

/** The chart the user is looking at, sent with every chat message. */
export interface ChartView {
  /** Base token symbol, e.g. SOL (the chart shows SOL/USDT). */
  symbol: string;
  timeframe: Timeframe;
}

export const LEVEL_KINDS = ["support", "resistance", "target", "invalidation", "entry"] as const;
export type LevelKind = (typeof LEVEL_KINDS)[number];

/** A labelled horizontal line the chat drew. */
export interface AgentLevel {
  price: number;
  kind: LevelKind;
  label: string;
}

/** One change to the chart, applied in order by the browser. */
export interface ChartAction {
  symbol?: string;
  timeframe?: Timeframe;
  /** Remove the chat's earlier levels and indicators first. */
  clear?: boolean;
  levels?: AgentLevel[];
  studies?: Study[];
}

const SYMBOL_RE = /^[A-Z0-9]{1,15}$/;
export const MAX_LEVELS = 12;
export const MAX_STUDIES = 5;

export const parseTimeframe = (v: unknown): Timeframe | undefined => TIMEFRAMES.find((t) => t === v);

export function parseSymbol(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().toUpperCase().replace(/\/?USDT?$/, "");
  return SYMBOL_RE.test(s) ? s : undefined;
}

export function parseChartView(input: unknown): ChartView | null {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const symbol = parseSymbol(o.symbol);
  const timeframe = parseTimeframe(o.timeframe);
  return symbol && timeframe ? { symbol, timeframe } : null;
}

export function parseLevels(input: unknown): AgentLevel[] {
  if (!Array.isArray(input)) return [];
  const out: AgentLevel[] = [];
  for (const raw of input.slice(0, MAX_LEVELS)) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const price = Number(o.price);
    const kind = LEVEL_KINDS.find((k) => k === o.kind) ?? "support";
    if (!(price > 0) || !Number.isFinite(price)) continue;
    const label = typeof o.label === "string" && o.label.trim() ? o.label.trim().slice(0, 24) : kind;
    out.push({ price, kind, label });
  }
  return out;
}

export function parseStudies(input: unknown): Study[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, MAX_STUDIES)
    .map(parseStudy)
    .filter((s): s is Study => s !== null);
}
