import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { getSolPrice } from "@valine/price";

export const MODEL = "claude-opus-5-5";

export const SYSTEM_PROMPT = `You are Valine, a concise assistant inside a Solana app.
When the user asks about the price of SOL, call get_sol_price and quote the number it returns,
with its source and time. Never state a SOL price from memory: if the tool fails, say the live
price is unavailable right now. Keep answers short. You do not give financial advice.`;

export const getSolPriceTool = betaTool({
  name: "get_sol_price",
  description:
    "Get the live SOL/USD spot price. Returns usd, source, fetchedAt (ISO time) and, when available, change24hPct.",
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  run: async () => JSON.stringify(await getSolPrice()),
});

let client: Anthropic | undefined;
export function anthropic(): Anthropic {
  // Resolves ANTHROPIC_API_KEY (or an `ant auth login` profile) from the environment.
  client ??= new Anthropic();
  return client;
}
