// The go-live ladder (added 22 Dec): paper first, then live at a tenth of the user's limits, then
// live at full limits. Steps unlock by paper track record; stepping up always needs the user's own
// confirmation in the app, and the app steps down by itself when live results drift from paper.
// Pure: the browser and the server both use it.
import type { RiskSettings } from "./index.ts";
import { normalizeSettings } from "./index.ts";

export type LadderStep = 0 | 1 | 2;
export const LADDER_STEPS: readonly LadderStep[] = [0, 1, 2];

export const LADDER = {
  0: { name: "Paper", note: "Simulated fills, no signing." },
  1: { name: "Live, small", note: "Real trades at a tenth of your limits." },
  2: { name: "Live, full", note: "Real trades at your full limits." },
} as const satisfies Record<LadderStep, { name: string; note: string }>;

/** What unlocks each step up. Paper trades are filled paper orders; closed means a sell that closed a position. */
export const UNLOCK = {
  /** paper -> live small */
  1: { paperTrades: 20, paperClosed: 5 },
  /** live small -> live full */
  2: { paperTrades: 50, paperClosed: 15, liveClosed: 10 },
} as const;

/** Share of the user's limits each step trades at. */
export const STEP_SCALE: Record<LadderStep, number> = { 0: 1, 1: 0.1, 2: 1 };

/** Junk becomes paper: the safe side. */
export function parseStep(v: unknown): LadderStep {
  return v === 1 || v === 2 ? v : 0;
}

/**
 * The limits a step trades at: dollar limits scaled (never below a dollar), the wallet warning as is.
 * Paper uses full limits: it's practice for the real thing.
 */
export function ladderSettings(settings: RiskSettings, step: LadderStep): RiskSettings {
  const s = normalizeSettings(settings);
  const k = STEP_SCALE[step];
  if (k === 1) return s;
  const scale = (usd: number) => Math.max(1, Math.floor(usd * k * 100) / 100);
  return { ...s, maxTradeUsd: scale(s.maxTradeUsd), dailyLossCapUsd: scale(s.dailyLossCapUsd), drawdownStopUsd: scale(s.drawdownStopUsd) };
}

/**
 * Wilson score interval: the likely range (95% by default) of the true win rate given `wins` out of
 * `n`. With few trades the range is wide, which is the point of showing it.
 */
export function winRange(wins: number, n: number, z = 1.96): { low: number; high: number; rate: number } | null {
  if (!(n > 0) || wins < 0 || wins > n) return null;
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half), rate: p };
}

export interface LadderRecord {
  /** filled paper orders */
  paperTrades: number;
  paperWins: number;
  paperClosed: number;
  liveWins: number;
  liveClosed: number;
}

export interface LadderStatus {
  step: LadderStep;
  /** The step above, if it's unlocked now. Moving there still needs the user's confirmation. */
  canStepUp: LadderStep | null;
  /** What's still missing for the next step, in plain words. Empty when unlocked or at the top. */
  missing: string[];
  paperRange: ReturnType<typeof winRange>;
  liveRange: ReturnType<typeof winRange>;
  /** Live results have drifted below paper: the app should step down one level. */
  drift: boolean;
}

/** Live trades needed before drift is judged: fewer is noise. */
export const DRIFT_MIN_LIVE = 10;

export function ladderStatus(step: LadderStep, r: LadderRecord): LadderStatus {
  const paperRange = winRange(r.paperWins, r.paperClosed);
  const liveRange = winRange(r.liveWins, r.liveClosed);
  // Drift: with enough live trades, even the top of the live range is below paper's point estimate.
  const drift = step > 0 && r.liveClosed >= DRIFT_MIN_LIVE && !!paperRange && !!liveRange && liveRange.high < paperRange.rate;

  const missing: string[] = [];
  let canStepUp: LadderStep | null = null;
  if (step === 0) {
    const u = UNLOCK[1];
    if (r.paperTrades < u.paperTrades) missing.push(`${u.paperTrades - r.paperTrades} more paper trades`);
    if (r.paperClosed < u.paperClosed) missing.push(`${u.paperClosed - r.paperClosed} more closed paper trades`);
    if (!missing.length) canStepUp = 1;
  } else if (step === 1) {
    const u = UNLOCK[2];
    if (r.paperTrades < u.paperTrades) missing.push(`${u.paperTrades - r.paperTrades} more paper trades`);
    if (r.paperClosed < u.paperClosed) missing.push(`${u.paperClosed - r.paperClosed} more closed paper trades`);
    if (r.liveClosed < u.liveClosed) missing.push(`${u.liveClosed - r.liveClosed} more closed live trades at this step`);
    if (drift) missing.push("live results back in line with paper");
    if (!missing.length) canStepUp = 2;
  }
  return { step, canStepUp, missing, paperRange, liveRange, drift };
}
