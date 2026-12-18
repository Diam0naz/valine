// Pulse's MEV guard. Jupiter's swap API lands transactions through its own pipeline (Beam) and picks a
// slippage tolerance in real time (RTSE), but it documents no guarantee against sandwiches. The
// tolerance is what a sandwich can take: a bot can push the price right up to your minimum output and
// the trade still lands. So Pulse does three things, all pure and checkable:
//   1. before you sign: score the order's exposure (tolerance in dollars, price impact, size vs the
//      pool) and propose a tighter slippage cap that still lets a normal fill land;
//   2. the server asks Jupiter again with that cap when its own tolerance is looser (opt-out);
//   3. after the fill: compare what arrived with the quote, and flag a fill worse than the quote by
//      more than a normal move, so the journal and the Pulse show possible extraction.

export type MevRisk = "low" | "medium" | "high";

export interface MevInput {
  /** Trade size in USD. */
  usd: number;
  /** Price impact in percent (e.g. 0.12 = 0.12%), as Jupiter reports it; sign ignored. */
  priceImpactPct: number | null;
  /** The slippage tolerance on the order, in bps (Jupiter's RTSE value, or a cap). */
  slippageBps: number | null;
  /** Liquidity of the traded token in USD, when known. */
  liquidityUsd: number | null;
  /** Route steps (more hops, more pools to sandwich). */
  hops: number;
}

export interface MevCheck {
  risk: MevRisk;
  /** The most a sandwich can take while the trade still lands, in USD. */
  exposureUsd: number;
  /** The tolerance on the order now. */
  slippageBps: number | null;
  /** The tolerance Pulse would cap it at. */
  capBps: number;
  /** Split into this many orders to keep each under the pool's comfortable size (1 = no need). */
  split: number;
  reasons: string[];
}

export const MEV_RAILS = {
  /** Never cap tighter than this: below it normal price movement makes orders fail. */
  floorBps: 30,
  ceilingBps: 300,
  /** Exposure in USD above which the order is high risk. */
  highExposureUsd: 10,
  mediumExposureUsd: 2,
  /** Share of the token's liquidity one order should stay under. */
  maxPoolShare: 0.005,
};

const abs = (n: number | null) => (n === null || !Number.isFinite(n) ? null : Math.abs(n));

/** A cap that covers the quote's own price impact with headroom, and no more. */
export function capFor(priceImpactPct: number | null): number {
  const impactBps = (abs(priceImpactPct) ?? 0) * 100;
  return Math.round(Math.min(MEV_RAILS.ceilingBps, Math.max(MEV_RAILS.floorBps, impactBps * 1.5 + MEV_RAILS.floorBps)));
}

export function assessMev(i: MevInput): MevCheck {
  const reasons: string[] = [];
  const impact = abs(i.priceImpactPct);
  const capBps = capFor(i.priceImpactPct);
  const exposureUsd = i.slippageBps !== null ? (i.usd * i.slippageBps) / 10_000 : (i.usd * capBps) / 10_000;
  const share = i.liquidityUsd && i.liquidityUsd > 0 ? i.usd / i.liquidityUsd : null;
  const split = share !== null && share > MEV_RAILS.maxPoolShare ? Math.min(5, Math.ceil(share / MEV_RAILS.maxPoolShare)) : 1;

  let score = 0;
  if (exposureUsd >= MEV_RAILS.highExposureUsd) {
    score += 2;
    reasons.push(`a sandwich could take up to $${exposureUsd.toFixed(2)} at this slippage`);
  } else if (exposureUsd >= MEV_RAILS.mediumExposureUsd) {
    score += 1;
    reasons.push(`up to $${exposureUsd.toFixed(2)} is exposed to sandwiching`);
  }
  if (impact !== null && impact > 2) {
    score += 2;
    reasons.push(`price impact ${impact.toFixed(2)}% is large: the pool is thin for this size`);
  } else if (impact !== null && impact > 0.5) {
    score += 1;
    reasons.push(`price impact ${impact.toFixed(2)}%`);
  }
  if (share !== null && share > 0.02) {
    score += 2;
    reasons.push(`this order is ${(share * 100).toFixed(1)}% of the token's liquidity`);
  } else if (split > 1) {
    score += 1;
    reasons.push(`this order is ${(share! * 100).toFixed(2)}% of the token's liquidity`);
  }
  if (i.hops >= 3) {
    score += 1;
    reasons.push(`${i.hops} pools on the route`);
  }
  if (i.slippageBps !== null && i.slippageBps > capBps * 1.5) reasons.push(`slippage ${i.slippageBps} bps is looser than the ${capBps} bps the quote needs`);
  const risk: MevRisk = score >= 3 ? "high" : score >= 1 ? "medium" : "low";
  if (!reasons.length) reasons.push("small order in a deep pool");
  return { risk, exposureUsd, slippageBps: i.slippageBps, capBps, split, reasons };
}

/** Should the server re-quote with Pulse's cap? Only when the order's own tolerance is looser. */
export function shouldCap(check: MevCheck): boolean {
  return check.slippageBps !== null && check.slippageBps > check.capBps;
}

export interface FillAudit {
  /** How far the fill came in below the quote, in bps (negative = better than quoted). */
  shortfallBps: number;
  suspicious: boolean;
  text: string;
}

/**
 * Compare a fill with its quote. A shortfall past half the tolerance (and over 15 bps) is more than
 * a normal move between quote and landing: possible sandwich, or a fast market.
 */
export function auditFill(quotedOut: number, filledOut: number, slippageBps: number | null): FillAudit | null {
  if (!(quotedOut > 0) || !(filledOut > 0)) return null;
  const shortfallBps = Math.round(((quotedOut - filledOut) / quotedOut) * 10_000);
  const limit = Math.max(15, (slippageBps ?? 50) / 2);
  const suspicious = shortfallBps > limit;
  const text =
    shortfallBps <= 0
      ? `filled ${Math.abs(shortfallBps)} bps better than quoted`
      : suspicious
        ? `filled ${shortfallBps} bps below the quote: possible sandwich or a fast move`
        : `filled ${shortfallBps} bps below the quote, within normal`;
  return { shortfallBps, suspicious, text };
}
