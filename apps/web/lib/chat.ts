import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { runClaude } from "./claude";
import { runGemini } from "./gemini";
import type { JournalDigest, OrderDraft, TradeContext, Watch } from "./order-types";
import type { Plan } from "./pulse/plans";
import type { OverlayRequest } from "./yield/model";
import { describeTerminal, type TerminalAction, type TerminalView } from "./terminal/model";
import type { ChatImage, ChatTurn, ToolContext } from "./tools";
import { MAX_PICTURES, type ChatPicture } from "./chat-pictures";
import { EMPTY_LAB, type LabDigest, type LabRunRecord } from "./lab/log";

export type Provider = "gemini" | "claude";
export type ChatResult = {
  reply: string;
  provider: Provider;
  model: string;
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
  /** Pictures to show under the reply. */
  pictures: ChatPicture[];
};

/** A failure the route can show the user as is. */
export class ChatError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Gemini (free tier) first when GEMINI_API_KEY is set; Claude (paid) as the fallback. */
export async function chat(
  input: ChatTurn[],
  trade: TradeContext,
  images: ChatImage[] = [],
  journal: JournalDigest[] = [],
  terminal: TerminalView | null = null,
  pulse: string[] = [],
  lab: LabDigest = EMPTY_LAB,
): Promise<ChatResult> {
  // Tell the model what's on screen and what Pulse saw, on the newest message only.
  const head = [
    terminal ? describeTerminal(terminal) : "",
    pulse.length ? `[Pulse pulse, newest first: ${pulse.join(" | ")}]` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const turns = head ? input.map((t, i) => (i === input.length - 1 ? { ...t, content: `${head}\n${t.content}` } : t)) : input;
  const geminiSetUp = !!process.env.GEMINI_API_KEY;
  if (geminiSetUp) {
    // A fresh context per attempt: nothing from a failed Gemini run leaks into Claude's answer.
    const ctx: ToolContext = { trade, orders: [], watches: [], journal, terminal, actions: [], plans: [], overlays: [], lab: { trials: lab.trials, log: lab.log }, labRuns: [], pictures: [] };
    try {
      return { ...(await runGemini(turns, images, ctx)), provider: "gemini", focus: ctx.focus, orders: ctx.orders, watches: ctx.watches, actions: ctx.actions, plans: ctx.plans, overlays: ctx.overlays, labRuns: ctx.labRuns, pictures: ctx.pictures.slice(0, MAX_PICTURES) };
    } catch (err) {
      console.error("[chat] Gemini failed, falling back to Claude:", err);
    }
  }

  const ctx: ToolContext = { trade, orders: [], watches: [], journal, terminal, actions: [], plans: [], overlays: [], lab: { trials: lab.trials, log: lab.log }, labRuns: [], pictures: [] };
  try {
    return { ...(await runClaude(turns, images, ctx)), provider: "claude", focus: ctx.focus, orders: ctx.orders, watches: ctx.watches, actions: ctx.actions, plans: ctx.plans, overlays: ctx.overlays, labRuns: ctx.labRuns, pictures: ctx.pictures.slice(0, MAX_PICTURES) };
  } catch (err) {
    console.error("[chat] Claude failed:", err);
    const prefix = geminiSetUp ? "Gemini failed and " : "";
    if (err instanceof Anthropic.CredentialsError || err instanceof Anthropic.AuthenticationError) {
      throw new ChatError(
        geminiSetUp
          ? "Gemini failed and the server has no valid Anthropic credentials for the Claude fallback. Check GEMINI_API_KEY and ANTHROPIC_API_KEY."
          : "No chat model is set up. Set GEMINI_API_KEY (free tier) or ANTHROPIC_API_KEY on the server.",
        500,
      );
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw new ChatError(`${prefix}Claude is rate limited, try again shortly.`, 429);
    }
    if (err instanceof Anthropic.APIError) {
      throw new ChatError(`${prefix}Claude API error (${err.status ?? "no status"}).`, 502);
    }
    throw new ChatError(`${prefix}Claude failed too. Chat is unavailable right now.`, 500);
  }
}
