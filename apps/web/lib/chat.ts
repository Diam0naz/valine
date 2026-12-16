import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { runClaude } from "./claude";
import { runGemini } from "./gemini";
import type { ChatTurn } from "./tools";

export type Provider = "gemini" | "claude";
export type ChatResult = { reply: string; provider: Provider; model: string };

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
export async function chat(turns: ChatTurn[]): Promise<ChatResult> {
  const geminiSetUp = !!process.env.GEMINI_API_KEY;
  if (geminiSetUp) {
    try {
      return { ...(await runGemini(turns)), provider: "gemini" };
    } catch (err) {
      console.error("[chat] Gemini failed, falling back to Claude:", err);
    }
  }

  try {
    return { ...(await runClaude(turns)), provider: "claude" };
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
