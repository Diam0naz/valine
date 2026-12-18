// Pulse's trade orchestration: a plan is "when X happens on this chart, get this order ready".
// X is a crossing of a drawing (yours or the agent's) or a detector signal. When it fires, Pulse
// prepares an order card through the same risk checks as the chat; the trader still confirms and
// signs. Pure: shared by the browser engine, the agent's tools and the tests.
import type { Signal, SignalKind } from "./signals.ts";
import type { WatchOrder } from "../order-types.ts";

export const SIGNAL_KINDS = ["cross", "zone", "volume", "rsi", "breakout", "impulse"] as const satisfies readonly SignalKind[];

export type PlanTrigger =
  | { kind: "drawing"; drawingId: string; direction?: "up" | "down" }
  | { kind: "signal"; signal: SignalKind; direction?: "up" | "down" };

export interface Plan {
  id: string;
  /** chartKey of the token the plan watches (upper-case symbol) */
  symbol: string;
  mint?: string;
  trigger: PlanTrigger;
  order?: WatchOrder;
  note: string;
  by: "you" | "agent";
  createdAt: number;
  firedAt: number | null;
  /** The signal text that fired it. */
  firedText?: string;
  firedPrice?: number;
}

export const MAX_PLANS = 20;

export function matches(plan: Plan, s: Signal): boolean {
  if (plan.firedAt !== null || plan.symbol !== s.symbol.toUpperCase()) return false;
  const t = plan.trigger;
  if (t.direction && t.direction !== s.direction) return false;
  if (t.kind === "drawing") return (s.kind === "cross" || s.kind === "zone") && s.drawingId === t.drawingId;
  return s.kind === t.signal;
}

const fmtUsd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 1 ? 2 : 6 })}`;

export function describePlan(p: Plan, drawingName?: (id: string) => string | undefined): string {
  const t = p.trigger;
  const dir = t.direction === "up" ? " upward" : t.direction === "down" ? " downward" : "";
  const when =
    t.kind === "drawing"
      ? `${p.symbol} crosses${dir} ${drawingName?.(t.drawingId) ?? `drawing ${t.drawingId}`}`
      : `${p.symbol} fires a${dir} ${t.signal} signal`;
  const order = p.order
    ? `, then prepare a ${p.order.side} of ${p.order.amountUsd ? fmtUsd(p.order.amountUsd) : `${p.order.amountTokens} ${p.symbol}`}`
    : "";
  const state = p.firedAt ? ` (fired${p.firedPrice ? ` at ${fmtUsd(p.firedPrice)}` : ""})` : "";
  return `When ${when}${order}${state}${p.note ? `: ${p.note}` : ""}`;
}

/* ------------------------------------------------------------ parsing */

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const dirOf = (v: unknown) => (v === "up" || v === "down" ? v : undefined);

export function parseWatchOrder(v: unknown): WatchOrder | { error: string } | undefined {
  const o = obj(v);
  if (!o) return undefined;
  if (o.side !== "buy" && o.side !== "sell") return { error: "order.side must be buy or sell" };
  const amountUsd = pos(o.amountUsd);
  const amountTokens = pos(o.amountTokens);
  if (!amountUsd && !amountTokens) return { error: "order needs amountUsd or amountTokens" };
  return {
    side: o.side,
    ...(amountUsd ? { amountUsd } : { amountTokens }),
    ...(o.quote === "SOL" || o.quote === "USDC" ? { quote: o.quote } : {}),
    thesis: str(o.thesis, 400),
    invalidation: str(o.invalidation, 400),
    invalidationPrice: pos(o.invalidationPrice) ?? null,
  };
}

/** A plan from the agent's arm_plan call (or the UI). Returns an error string for the model. */
export function parsePlan(raw: unknown, by: Plan["by"], now = Date.now()): Plan | { error: string } {
  const r = obj(raw);
  if (!r) return { error: "plan must be an object" };
  const symbol = str(r.symbol, 15).toUpperCase();
  if (!/^[A-Z0-9$._-]{1,15}$/.test(symbol)) return { error: "plan needs the token symbol on the chart" };
  let trigger: PlanTrigger;
  const direction = dirOf(r.direction);
  if (typeof r.drawingId === "string" && r.drawingId) {
    trigger = { kind: "drawing", drawingId: r.drawingId.slice(0, 40), ...(direction && { direction }) };
  } else {
    const signal = SIGNAL_KINDS.find((k) => k === r.signal);
    if (!signal) return { error: `plan needs drawingId or signal (one of ${SIGNAL_KINDS.join(", ")})` };
    trigger = { kind: "signal", signal, ...(direction && { direction }) };
  }
  const order = parseWatchOrder(r.order);
  if (order && "error" in order) return order;
  const mint = typeof r.mint === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r.mint) ? r.mint : undefined;
  return {
    id: `p${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    symbol,
    ...(mint && { mint }),
    trigger,
    ...(order && { order }),
    note: str(r.note, 200),
    by,
    createdAt: now,
    firedAt: null,
  };
}
