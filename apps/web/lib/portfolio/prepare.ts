"use client";

import { PRESETS, exitPlan, rebalancePlan } from "./model";
import { usePortfolio } from "./store";
import { yieldBookNow } from "../yield/store";

export interface PrepareRequest {
  plan: "exit" | "rebalance";
  /** exit: share of each position, 1..100 */
  sharePct?: number;
  /** exit: only these symbols (case-insensitive) */
  symbols?: string[];
  preset?: keyof typeof PRESETS;
}

/**
 * Builds a plan from the current snapshot and puts it in the Portfolio tab for review.
 * Returns a line saying what happened. Never quotes or signs.
 */
export function preparePlan(r: PrepareRequest): string {
  const s = usePortfolio.getState();
  const snap = s.snapshot;
  if (!snap) return "The portfolio hasn't loaded yet: try again in a moment.";
  if (r.plan === "exit") {
    const share = Math.min(100, Math.max(1, r.sharePct ?? s.protect.exitSharePct));
    const wanted = r.symbols?.map((x) => x.toUpperCase());
    const only = wanted ? snap.holdings.filter((h) => wanted.includes(h.symbol.toUpperCase())).map((h) => h.mint) : undefined;
    if (wanted && !only?.length) return `You don't hold ${wanted.join(", ")}${snap.source === "paper" ? " in paper" : ""}.`;
    const plan = exitPlan(snap.holdings, share, { only });
    if (!plan.legs.length) return plan.notes[0] ?? "Nothing to move.";
    s.setPending({ ...plan, why: `Move ${share}% of ${wanted ? wanted.join(", ") : "every position"} to USDC.`, at: Date.now() });
    return `Exit ready in Portfolio: ${plan.legs.length} sell${plan.legs.length > 1 ? "s" : ""} into USDC, about $${plan.legs.reduce((a, l) => a + l.usd, 0).toFixed(0)}. Review and sign it there.`;
  }
  if (r.preset) s.setPreset(r.preset);
  const after = usePortfolio.getState();
  const stockMints = new Set(yieldBookNow()?.assets.map((a) => a.mint) ?? []);
  const plan = rebalancePlan(snap.holdings, after.targets, { stockMints });
  s.setPending({ ...plan, why: `Back to your ${after.preset} targets.`, at: Date.now() });
  return plan.legs.length ? `Rebalance ready in Portfolio: ${plan.legs.length} swaps. Review and sign it there.` : (plan.notes[0] ?? "Nothing to rebalance.");
}
