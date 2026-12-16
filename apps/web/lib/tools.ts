import "server-only";
import { getSolPrice } from "@valine/price";
import { resolveToken } from "./jupiter";

/** One message of the conversation, as the browser sends it. */
export type ChatTurn = { role: "user" | "assistant"; content: string };

/** A chart screenshot attached to the newest user message. `data` is base64 without a data: prefix. */
export type ChatImage = { mimeType: "image/png" | "image/jpeg" | "image/webp"; data: string };

export const SYSTEM_PROMPT = `You are Valine, a concise trading assistant inside a Solana spot-trading app.
The user trades with their own wallet and signs every trade themselves; you never execute anything.

Data:
- For any token's price, market cap, liquidity, volume or safety facts, call get_token_info and quote
  what it returns, with the time. Never state a price from memory. If a tool fails, say the live data is
  unavailable right now. get_sol_price is a quick SOL/USD fallback.
- If get_token_info returns other tokens with a similar symbol, mention that look-alikes exist when the
  match is not verified.

Chart screenshots:
- When the user attaches a chart image, read it: pair and timeframe if visible, trend, key support and
  resistance levels, notable candles or volume, and any indicators shown. Say what you can't read.
- You cannot verify when or where the screenshot was taken; check the live price with get_token_info
  before treating the levels as current.

Every view or trade idea you give must end with a line starting "What would prove this wrong:" that
names a concrete level, event or condition that would invalidate it. Keep answers short. Ideas are not
financial advice: present them as scenarios for the user to decide on.`;

/** Per-request state the tools can read and write. */
export interface ToolContext {
  /** Token the chat last looked up, so the UI can point the chart at it. */
  focus?: string;
}

/**
 * Provider-neutral tool: Gemini declares it with `parametersJsonSchema`, Claude with
 * `input_schema`. `run` returns plain JSON-serialisable data, or throws.
 */
export interface ChatTool {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
}

export const getSolPriceTool: ChatTool = {
  name: "get_sol_price",
  description:
    "Get the live SOL/USD spot price. Returns usd, source, fetchedAt (ISO time) and, when available, change24hPct.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  run: async () => getSolPrice(),
};

export const getTokenInfoTool: ChatTool = {
  name: "get_token_info",
  description:
    "Look up a Solana token by symbol, name or mint address on Jupiter. Returns the best match " +
    "(mint, live USD price, 1h/24h change, 24h volume, liquidity, market cap, holders, verified flag, " +
    "organic score, mint/freeze authority status, top-holder share, first pool date) and up to four " +
    "other tokens matching the query.",
  parameters: {
    type: "object",
    properties: { query: { type: "string", description: "Symbol (e.g. SOL, JUP), name, or mint address." } },
    required: ["query"],
    additionalProperties: false,
  },
  run: async (args, ctx) => {
    const query = typeof args.query === "string" ? args.query : "";
    const found = await resolveToken(query);
    if (!found) return { error: `No Solana token found for "${query}".` };
    ctx.focus = found.token.symbol;
    return {
      token: found.token,
      otherMatches: found.others.map((t) => ({ symbol: t.symbol, name: t.name, mint: t.mint, verified: t.verified })),
      fetchedAt: new Date().toISOString(),
    };
  },
};

export const TOOLS: ChatTool[] = [getTokenInfoTool, getSolPriceTool];

/** Runs a tool by name. Never throws: failures come back as { error } for the model to read. */
export async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ ok: true; output: unknown } | { ok: false; error: string }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `Unknown tool: ${name}` };
  try {
    return { ok: true, output: await tool.run(args ?? {}, ctx) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
