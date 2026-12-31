import "server-only";
import type { CustomSpec } from "./lab/rules";
import Anthropic from "@anthropic-ai/sdk";
import { runClaude } from "./claude";
import { runGemini } from "./gemini";
import { ModelHealth, SKIP_WHILE_RESTING, classify, rank, scenarioOf, type Candidate, type FailureKind, type ProviderId, type Scenario } from "./models/catalog";
import { COMPAT, ProviderError, runCompat } from "./models/openai-compat";
import { candidates } from "./models/sources";
import type { JournalDigest, OrderDraft, TradeContext, Watch } from "./order-types";
import type { Plan } from "./pulse/plans";
import type { OverlayRequest } from "./yield/model";
import { describeTerminal, type TerminalAction, type TerminalView } from "./terminal/model";
import type { ChatImage, ChatTurn, ToolContext } from "./tools";
import { MAX_PICTURES, type ChatPicture } from "./chat-pictures";
import { EMPTY_LAB, type LabDigest, type LabRunRecord } from "./lab/log";

export type Provider = ProviderId;
export type ChatResult = {
  reply: string;
  provider: Provider;
  model: string;
  /** the model costs nothing (false only for the paid Claude fallback) */
  free: boolean;
  /** what kind of message the router judged this to be */
  scenario: Scenario;
  /** Symbol of the token the chat looked up last, for the chart. */
  focus?: string;
  /** Order previews to show as cards. */
  orders: OrderDraft[];
  /** Watches set this turn, for the browser to store and run. */
  watches: Watch[];
  /** Changes to the terminal, applied in order. */
  actions: TerminalAction[];
  /** Pulse plans armed this turn. */
  plans: Plan[];
  /** Yield overlay cards to show. */
  overlays: OverlayRequest[];
  /** Backtests run this turn, for the browser to count and log. */
  labRuns: LabRunRecord[];
  labRules: CustomSpec[];
  notes: { text: string; tags: string[] }[];
  /** Pictures to show under the reply. */
  pictures: ChatPicture[];
};

/** A failure the route can show the user as is: plain words, no setup details (those go to the server log). */
export class ChatError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** What the user reads when no model could answer. */
export const FRIENDLY = {
  notSetUp: "The assistant isn't switched on yet, so it can't answer messages. Your message is still in the box.",
  busy: "The assistant is busy right now and couldn't answer. Your message is still in the box, so try again in a minute.",
  failed: "Something went wrong while the assistant was answering. Your message is still in the box, so try again in a moment.",
} as const;

/** One health record for the whole server process: what each model did in real answers. */
const health = new ModelHealth();

/** Time for all tries together, inside the route's 120 s. */
const TURN_BUDGET_MS = 105_000;
/** Models tried for one message before giving up. */
const MAX_TRIES = 5;

export interface Attempt {
  provider: ProviderId;
  model: string;
  ok: boolean;
  ms: number;
  failure?: FailureKind;
}

function errorInfo(err: unknown): { status?: number; message: string; retryAfterMs?: number } {
  if (err instanceof ProviderError) return { status: err.status, message: err.message, retryAfterMs: err.retryAfterMs };
  if (err instanceof Anthropic.CredentialsError) return { status: 401, message: err.message };
  if (err instanceof Anthropic.APIError) return { status: err.status, message: err.message };
  return { message: err instanceof Error ? `${err.name} ${err.message}` : String(err) };
}

async function runOne(c: Candidate, turns: ChatTurn[], images: ChatImage[], ctx: ToolContext, deadline: number) {
  switch (c.provider) {
    case "gemini":
      return runGemini(c.model, turns, images, ctx, deadline);
    case "openrouter":
    case "groq":
    case "nvidia":
      return runCompat(COMPAT[c.provider], c.model, turns, images, ctx, deadline);
    case "claude":
      return runClaude(turns, images, ctx);
  }
}

/**
 * Answers with the best free model for this message that is up right now (lib/models/catalog),
 * trying the next one when it fails; Claude (paid) is the last resort when its key is set.
 */
export async function chat(
  input: ChatTurn[],
  trade: TradeContext,
  images: ChatImage[] = [],
  journal: JournalDigest[] = [],
  terminal: TerminalView | null = null,
  pulse: string[] = [],
  lab: LabDigest = EMPTY_LAB,
  memory: string[] = [],
): Promise<ChatResult> {
  // Tell the model what's on screen and what Pulse saw, on the newest message only.
  const head = [
    terminal ? describeTerminal(terminal) : "",
    pulse.length ? `[Pulse pulse, newest first: ${pulse.join(" | ")}]` : "",
    memory.length ? `[Your notes: ${memory.join(" | ")}]` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const turns = head ? input.map((t, i) => (i === input.length - 1 ? { ...t, content: `${head}\n${t.content}` } : t)) : input;

  const { list } = await candidates();
  if (!list.length) {
    console.error("[chat] no chat model is set up: set GEMINI_API_KEY, OPENROUTER_API_KEY or GROQ_API_KEY (free), or ANTHROPIC_API_KEY (paid).");
    throw new ChatError(FRIENDLY.notSetUp, 503);
  }
  const scenario = scenarioOf(input[input.length - 1]?.content ?? "", images.length);
  const order = rank(list, scenario, health, Date.now());
  if (!order.length) {
    console.error(`[chat] no model on the server can take a ${scenario} message`);
    throw new ChatError(images.length ? "The assistant can't look at pictures right now. Try sending the message without the picture." : FRIENDLY.busy, 503);
  }

  const started = Date.now();
  const deadline = started + TURN_BUDGET_MS;
  const attempts: Attempt[] = [];
  const refused = new Set<ProviderId>();
  let tries = 0;
  for (const c of order) {
    if (tries >= MAX_TRIES || deadline - Date.now() < 3_000) break;
    if (refused.has(c.provider)) continue;
    // A model whose quota is spent, or that refused this size, won't answer seconds later: don't wait on it.
    if (c.resting && c.record.lastFailure && SKIP_WHILE_RESTING.has(c.record.lastFailure)) continue;
    tries++;
    // A fresh context per try: nothing from a failed try leaks into the next answer.
    const ctx: ToolContext = { trade, orders: [], watches: [], journal, terminal, actions: [], plans: [], overlays: [], lab: { trials: lab.trials, log: lab.log }, labRuns: [], labRules: [], notes: [], pictures: [] };
    const t0 = Date.now();
    try {
      const r = await runOne(c, turns, images, ctx, deadline);
      health.success(c, Date.now() - t0);
      attempts.push({ provider: c.provider, model: c.model, ok: true, ms: Date.now() - t0 });
      if (attempts.length > 1) console.info(`[chat] ${scenario}: answered by ${c.provider}:${r.model} after ${attempts.length - 1} failed tries`);
      return {
        ...r,
        provider: c.provider,
        free: c.free,
        scenario,
        focus: ctx.focus,
        orders: ctx.orders,
        watches: ctx.watches,
        actions: ctx.actions,
        plans: ctx.plans,
        overlays: ctx.overlays,
        labRuns: ctx.labRuns,
        labRules: ctx.labRules,
        notes: ctx.notes,
        pictures: ctx.pictures.slice(0, MAX_PICTURES),
      };
    } catch (err) {
      const info = errorInfo(err);
      const kind = classify(info.status, info.message);
      health.failure(c, kind, Date.now(), info.retryAfterMs);
      // A refused key is the provider's, not the model's: rest all its models and skip them now.
      if (kind === "auth") {
        refused.add(c.provider);
        for (const o of order) if (o.provider === c.provider) health.failure(o, "auth", Date.now());
      }
      attempts.push({ provider: c.provider, model: c.model, ok: false, ms: Date.now() - t0, failure: kind });
      console.warn(`[chat] ${c.provider}:${c.model} failed (${kind}): ${info.message.slice(0, 300)}`);
    }
  }
  const kinds = new Set(attempts.map((a) => a.failure));
  if (attempts.length && [...kinds].every((k) => k === "auth")) {
    console.error("[chat] every provider refused its key: check the API keys on the server.");
    throw new ChatError(FRIENDLY.notSetUp, 503);
  }
  throw new ChatError([...kinds].some((k) => k === "rate" || k === "busy" || k === "not_free" || k === "quota" || k === "too_large") || !attempts.length ? FRIENDLY.busy : FRIENDLY.failed, 503);
}

/** The ranking as it stands, for the status page: no keys, only names and records. */
export async function routerStatus() {
  const { list, sources } = await candidates();
  const now = Date.now();
  const view = (s: Scenario) =>
    rank(list, s, health, now)
      .slice(0, 6)
      .map((r) => ({
        provider: r.provider,
        model: r.model,
        free: r.free,
        resting: r.resting,
        ...(r.resting && { restingFor: Math.round((r.record.restUntil - now) / 1000), why: r.record.lastFailure }),
        answers: r.record.answers,
        failures: r.record.failures,
        avgMs: r.record.ms === null ? null : Math.round(r.record.ms),
        score: Math.round(r.score * 10) / 10,
      }));
  return { sources, quick: view("quick"), deep: view("deep"), vision: view("vision") };
}
