import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { runClaude } from "./claude";
import { runGemini } from "./gemini";
import type { JournalDigest, OrderDraft, TradeContext, Watch } from "./order-types";
import type { ChartAction, ChartView } from "./chart/actions";
import type { ChatImage, ChatTurn, ToolContext } from "./tools";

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
  /** Changes to the chart beside the chat, applied in order. */
  chartActions: ChartAction[];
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
  image?: ChatImage,
  journal: JournalDigest[] = [],
  chart: ChartView | null = null,
): Promise<ChatResult> {
  // Tell the model which chart is on screen, on the newest message only.
  const turns = chart
    ? input.map((t, i) =>
        i === input.length - 1 ? { ...t, content: `[Chart on screen: ${chart.symbol}/USDT, ${chart.timeframe}]\n${t.content}` } : t,
      )
    : input;
  const geminiSetUp = !!process.env.GEMINI_API_KEY;
  if (geminiSetUp) {
    // A fresh context per attempt: nothing from a failed Gemini run leaks into Claude's answer.
    const ctx: ToolContext = { trade, orders: [], watches: [], journal, chart, chartActions: [] };
    try {
      return { ...(await runGemini(turns, image, ctx)), provider: "gemini", focus: ctx.focus, orders: ctx.orders, watches: ctx.watches, chartActions: ctx.chartActions };
    } catch (err) {
      console.error("[chat] Gemini failed, falling back to Claude:", err);
    }
  }

  const ctx: ToolContext = { trade, orders: [], watches: [], journal, chart, chartActions: [] };
  try {
    return { ...(await runClaude(turns, image, ctx)), provider: "claude", focus: ctx.focus, orders: ctx.orders, watches: ctx.watches, chartActions: ctx.chartActions };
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
