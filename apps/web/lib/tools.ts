import "server-only";
import { getSolPrice } from "@valine/price";

/** One message of the conversation, as the browser sends it. */
export type ChatTurn = { role: "user" | "assistant"; content: string };

export const SYSTEM_PROMPT = `You are Valine, a concise assistant inside a Solana app.
When the user asks about the price of SOL, call get_sol_price and quote the number it returns,
with its source and time. Never state a SOL price from memory: if the tool fails, say the live
price is unavailable right now. Keep answers short. You do not give financial advice.`;

/**
 * Provider-neutral tool definition: Gemini declares it with `parametersJsonSchema`,
 * Claude with `input_schema`. `run` returns plain JSON-serialisable data.
 */
export const getSolPriceTool = {
  name: "get_sol_price",
  description:
    "Get the live SOL/USD spot price. Returns usd, source, fetchedAt (ISO time) and, when available, change24hPct.",
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  run: async (_args: Record<string, never>) => getSolPrice(),
} as const;
