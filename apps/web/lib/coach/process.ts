// The 80/20 split. Valine does the 80%: gathering data, reading charts, finding levels, doing the
// sizing math, routing, MEV, monitoring and the numbers in a review. The trader keeps the 20% that
// decides whether a trade is theirs: five calls, in order, on every trade. This file defines them,
// checks them, and scores how well a trader keeps to them. Pure: shared by the browser and tests.
import { microsToNumber, priceOf, usdToMicros } from "@valine/risk";

export type CallId = "context" | "thesis" | "wrongIf" | "size" | "review";

export interface Call {
  id: CallId;
  n: number;
  title: string;
  /** The question the trader answers. */
  question: string;
  /** What the trader does: the 20%. */
  you: string;
  /** What Valine does for this step: the 80%. */
  app: string;
  /** A rule of thumb to adopt. */
  rule: string;
}

export const CALLS: Call[] = [
  {
    id: "context",
    n: 1,
    title: "Context",
    question: "Is this a market I want to trade today?",
    you: "Choose: trade normally, trade smaller, or sit out.",
    app: "Fear & Greed, SOL's trend, what CT is fixated on, your drawdown and Pulse's alerts, in one read.",
    rule: "When you can't say what kind of market it is, trade smaller or not at all.",
  },
  {
    id: "thesis",
    n: 2,
    title: "Thesis",
    question: "What do you expect, and why?",
    you: "One sentence in your own words: \"I expect X because Y.\"",
    app: "The evidence: trend, levels, volume, momentum, news and attention, with the agent's read for comparison.",
    rule: "If you can't write the because, it's a hunch, not a trade.",
  },
  {
    id: "wrongIf",
    n: 3,
    title: "Wrong if",
    question: "At what price are you wrong?",
    you: "Pick the price that kills the idea, before you enter, and accept it.",
    app: "Suggests the nearest real support or resistance and checks it's on the right side of the price.",
    rule: "Decide where you're wrong while you're calm. Never move it further away once in.",
  },
  {
    id: "size",
    n: 4,
    title: "Size",
    question: "How much can you lose if you're wrong?",
    you: "Pick the risk: a share of your account (0.5–1% is a sound default).",
    app: "Turns risk and the wrong-if distance into a position size, inside your limits.",
    rule: "Size from what you can lose, not from what you hope to make.",
  },
  {
    id: "review",
    n: 5,
    title: "Review",
    question: "Did you follow your plan, and what did you learn?",
    you: "Grade the decision, not the result: thesis right? plan followed? one lesson.",
    app: "P&L since entry, whether price hit your wrong-if, and your process score over time.",
    rule: "A losing trade that followed the plan is a good trade. A winner that broke it is a warning.",
  },
];

/* ------------------------------------------------------------- context */

export type ContextChoice = "trade" | "smaller" | "sit_out";

export interface ContextRead {
  regime: "calm" | "choppy" | "stressed";
  suggest: ContextChoice;
  reasons: string[];
}

/** The app's read of the market for call 1. The trader makes the call. */
export function readContext(input: { fearGreed: number | null; solChange24h: number | null; drawdownPct: number | null; alerts: number }): ContextRead {
  const reasons: string[] = [];
  let stress = 0;
  const fg = input.fearGreed;
  if (fg !== null) {
    if (fg <= 20 || fg >= 80) {
      stress += 2;
      reasons.push(`Fear & Greed at ${fg}: ${fg <= 20 ? "extreme fear, moves are violent both ways" : "extreme greed, late entries get punished"}`);
    } else if (fg <= 35 || fg >= 65) {
      stress += 1;
      reasons.push(`Fear & Greed at ${fg}: sentiment leaning hard`);
    } else reasons.push(`Fear & Greed at ${fg}: neutral`);
  }
  const sol = input.solChange24h;
  if (sol !== null) {
    if (Math.abs(sol) >= 8) {
      stress += 2;
      reasons.push(`SOL ${sol > 0 ? "+" : ""}${sol.toFixed(1)}% in 24h: a big day`);
    } else if (Math.abs(sol) >= 4) {
      stress += 1;
      reasons.push(`SOL ${sol > 0 ? "+" : ""}${sol.toFixed(1)}% in 24h`);
    }
  }
  if (input.drawdownPct !== null && input.drawdownPct >= 5) {
    stress += input.drawdownPct >= 10 ? 2 : 1;
    reasons.push(`you're ${input.drawdownPct.toFixed(1)}% off your 24h peak: losses push people into revenge trades`);
  }
  if (input.alerts > 0) {
    stress += 1;
    reasons.push(`${input.alerts} active Pulse alert${input.alerts > 1 ? "s" : ""}`);
  }
  const regime = stress >= 4 ? "stressed" : stress >= 2 ? "choppy" : "calm";
  return { regime, suggest: regime === "stressed" ? "sit_out" : regime === "choppy" ? "smaller" : "trade", reasons };
}

/* ---------------------------------------------------------- plan check */

export interface PlanInput {
  side: "buy" | "sell";
  /** current price of the traded token */
  entry: number;
  wrongIf: number | null;
  thesis: string;
  /** % of account at risk, e.g. 1 */
  riskPct: number | null;
  context: ContextChoice | null;
}

export interface PlanIssue {
  call: CallId;
  level: "block" | "warn";
  text: string;
}

const MIN_THESIS = 20;

/** Checks the four pre-trade calls. "block" stops Confirm in coach mode; "warn" teaches. */
export function checkPlan(p: PlanInput): PlanIssue[] {
  const out: PlanIssue[] = [];
  if (!p.context) out.push({ call: "context", level: "block", text: "Make your context call first." });
  else if (p.context === "sit_out") out.push({ call: "context", level: "block", text: "You called sit out: that's a valid trade decision. Dismiss this card." });

  const t = p.thesis.trim();
  if (t.length < MIN_THESIS) out.push({ call: "thesis", level: "block", text: "Write your thesis: one sentence, what you expect and why." });
  else if (!/\b(because|since|as|after|on|due|if)\b/i.test(t)) out.push({ call: "thesis", level: "warn", text: "Add the why: \"…because …\"." });

  if (p.wrongIf === null || !(p.wrongIf > 0)) out.push({ call: "wrongIf", level: "block", text: "Set the price where you're wrong." });
  else if (p.entry > 0) {
    const below = p.wrongIf < p.entry;
    if (p.side === "buy" && !below) out.push({ call: "wrongIf", level: "block", text: "For a buy, wrong-if must be below the current price." });
    else if (p.side === "sell" && below) out.push({ call: "wrongIf", level: "block", text: "For a sell, wrong-if must be above the current price." });
    else {
      const dist = Math.abs(p.entry - p.wrongIf) / p.entry;
      if (dist < 0.005) out.push({ call: "wrongIf", level: "warn", text: `Only ${(dist * 100).toFixed(2)}% away: normal noise will stop you out.` });
      if (dist > 0.3) out.push({ call: "wrongIf", level: "warn", text: `${(dist * 100).toFixed(0)}% away: that's a hope, not a stop. Size will be tiny.` });
    }
  }

  if (p.riskPct === null || !(p.riskPct > 0)) out.push({ call: "size", level: "block", text: "Pick how much of your account you'll risk." });
  else if (p.riskPct > 2) out.push({ call: "size", level: "warn", text: `${p.riskPct}% per trade: five losers in a row costs ${Math.round((1 - (1 - p.riskPct / 100) ** 5) * 100)}% of the account.` });
  return out;
}

/**
 * Call 4's math: position size from risk, in integer micro-dollars. Losing `riskPct` of `accountUsd`
 * if price reaches `wrongIf` from `entry`. Capped by the max trade size; says when the cap bit.
 * Inputs are converted from their decimal form once; the `usd`/`riskUsd` numbers are for display.
 */
export function sizeFromRisk(p: { accountUsd: number; riskPct: number; entry: number; wrongIf: number; maxTradeUsd: number }): {
  usdMicros: bigint;
  riskMicros: bigint;
  usd: number;
  riskUsd: number;
  distancePct: number;
  capped: boolean;
} | null {
  if (!(p.accountUsd > 0) || !(p.riskPct > 0) || !(p.entry > 0) || !(p.wrongIf > 0) || p.entry === p.wrongIf) return null;
  const entry = priceOf(p.entry);
  const wrong = priceOf(p.wrongIf);
  const dist = entry > wrong ? entry - wrong : wrong - entry;
  const riskBps = BigInt(Math.round(p.riskPct * 100));
  const riskMicros = (usdToMicros(p.accountUsd) * riskBps) / 10_000n;
  const raw = dist > 0n ? (riskMicros * entry) / dist : 0n;
  const max = usdToMicros(p.maxTradeUsd);
  const usdMicros = raw > max ? max : (raw / 10_000n) * 10_000n; // whole cents
  return {
    usdMicros,
    riskMicros,
    usd: microsToNumber(usdMicros),
    riskUsd: microsToNumber(riskMicros),
    distancePct: Number((dist * 10_000n) / entry) / 100,
    capped: raw > max,
  };
}

/* -------------------------------------------------------------- review */

export interface TradeReview {
  thesis: "right" | "wrong" | "early";
  followed: boolean;
  lesson: string;
  at: number;
}

/** What the coach records on a journal entry. */
export interface CoachRecord {
  context: ContextChoice;
  /** true when the trader wrote the thesis; false when they adopted the agent's */
  ownThesis: boolean;
  wrongIf: number;
  riskPct: number;
  /** size the plan called for; compare with what was traded */
  plannedUsd: number | null;
}

export interface ProcessScore {
  trades: number;
  /** 0..100 per call, over the scored trades */
  byCall: Record<CallId, number>;
  overall: number;
  /** consecutive most-recent trades with every call made */
  streak: number;
  /** what to work on next */
  focus: CallId | null;
}

/** How well the trader keeps to the five calls, over their last `window` filled trades. */
export function scoreProcess(
  journal: { status: string; side: "buy" | "sell"; at: number; usd: number; thesis?: string; invalidationPrice?: number | null; coach?: CoachRecord; review?: TradeReview }[],
  now: number,
  window = 20,
): ProcessScore {
  // Buys are scored: exits and other sells skip the calls on purpose (getting out must be fast).
  const trades = journal.filter((e) => e.status === "filled" && e.side === "buy").slice(0, window);
  const zero = { context: 0, thesis: 0, wrongIf: 0, size: 0, review: 0 };
  if (!trades.length) return { trades: 0, byCall: zero, overall: 0, streak: 0, focus: "context" };
  const hit = { ...zero };
  let streak = 0;
  let streaking = true;
  for (const e of trades) {
    const c = e.coach;
    // 1 = call made, 0.5 = half made (an adopted thesis: following a plan is fine, writing it is the skill).
    const marks: Record<CallId, number> = {
      context: c ? 1 : 0,
      thesis: c ? (c.ownThesis ? 1 : 0.5) : 0,
      wrongIf: c?.wrongIf || e.invalidationPrice ? 1 : 0,
      // On plan: traded no more than 10% over the planned size.
      size: c && c.plannedUsd !== null && e.usd <= c.plannedUsd * 1.1 ? 1 : 0,
      // Reviews are due after a day; a younger trade isn't held against the trader.
      review: e.review || now - e.at < 24 * 3_600_000 ? 1 : 0,
    };
    for (const k of Object.keys(marks) as CallId[]) hit[k] += marks[k];
    if (streaking && Object.values(marks).every((m) => m >= 0.5)) streak += 1;
    else streaking = false;
  }
  const byCall = Object.fromEntries((Object.keys(hit) as CallId[]).map((k) => [k, Math.round((hit[k] / trades.length) * 100)])) as Record<CallId, number>;
  const overall = Math.round(Object.values(byCall).reduce((a, b) => a + b, 0) / 5);
  const weakest = (Object.keys(byCall) as CallId[]).reduce((a, b) => (byCall[b] < byCall[a] ? b : a));
  return { trades: trades.length, byCall, overall, streak, focus: byCall[weakest] >= 90 ? null : weakest };
}

/* ------------------------------------------------- practice: call it first */

export interface MyRead {
  bias: "up" | "down" | "sideways";
  supports: number[];
  resistances: number[];
}

export interface AppRead {
  trend: "up" | "down" | "sideways";
  supports: number[];
  resistances: number[];
  last: number;
  /** typical bar range, % of price: levels within about half of it count as the same */
  atrPct: number | null;
}

export interface Comparison {
  score: number;
  bias: { match: boolean; text: string };
  levels: { price: number; kind: "support" | "resistance"; matched: number | null }[];
  missed: { price: number; kind: "support" | "resistance" }[];
  tips: string[];
}

/** Scores the trader's read against the app's: trend agreement and how many levels line up. */
export function compareReads(mine: MyRead, app: AppRead): Comparison {
  const tol = Math.max(0.004, ((app.atrPct ?? 1) / 100) * 0.6) * app.last;
  const match = (p: number, list: number[]) => list.find((x) => Math.abs(x - p) <= tol) ?? null;
  const near = (list: number[]) => [...list].sort((a, b) => Math.abs(a - app.last) - Math.abs(b - app.last)).slice(0, 2);
  const levels = [
    ...mine.supports.map((p) => ({ price: p, kind: "support" as const, matched: match(p, app.supports) })),
    ...mine.resistances.map((p) => ({ price: p, kind: "resistance" as const, matched: match(p, app.resistances) })),
  ];
  const missed = [
    ...near(app.supports).filter((p) => !match(p, mine.supports)).map((p) => ({ price: p, kind: "support" as const })),
    ...near(app.resistances).filter((p) => !match(p, mine.resistances)).map((p) => ({ price: p, kind: "resistance" as const })),
  ];
  const biasMatch = mine.bias === app.trend;
  const tips: string[] = [];
  if (!biasMatch) {
    tips.push(
      app.trend === "sideways"
        ? "The app sees a range: price is between its moving averages with no clear higher highs or lower lows. In a range, buy near support and sell near resistance rather than chase."
        : `The app reads a ${app.trend}trend: price is ${app.trend === "up" ? "above" : "below"} its 20 and 50 EMAs. Check the higher timeframe before calling against it.`,
    );
  }
  const wrongSide = levels.filter((l) => (l.kind === "support" ? l.price > app.last : l.price < app.last));
  if (wrongSide.length) tips.push("Support sits below the current price and resistance above it: a level price has already broken through usually flips roles.");
  if (missed.length) tips.push("Look for prices where the chart turned more than once: each extra touch makes a level more important.");
  if (!levels.length) tips.push("Mark at least one support and one resistance: they're where your wrong-if and targets come from.");
  const levelScore = levels.length ? levels.filter((l) => l.matched !== null).length / levels.length : 0;
  const coverage = 1 - missed.length / Math.max(1, near(app.supports).length + near(app.resistances).length);
  const score = Math.round((biasMatch ? 40 : 0) + levelScore * 35 + coverage * 25);
  return {
    score,
    bias: { match: biasMatch, text: biasMatch ? `You both read ${app.trend}.` : `You read ${mine.bias}; the app reads ${app.trend}.` },
    levels,
    missed,
    tips,
  };
}
