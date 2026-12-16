import "server-only";
import { getSolPrice } from "@valine/price";
import { randomUUID } from "node:crypto";
import { resolveToken } from "./jupiter";
import type { OrderDraft, TradeContext } from "./order-types";
import { quote, sizeOrder, type ProposeArgs } from "./orders";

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

Orders:
- When the user asks to buy or sell (e.g. "buy $10 of SOL"), call propose_order with side, token, the
  size (amountUsd, or amountTokens for sells), a one-sentence thesis and the invalidation. Buys are
  paid in USDC unless the user says SOL; sells go to USDC unless they say SOL.
- propose_order only shows the user a preview card. Nothing executes until the user presses Confirm
  (and, in live mode, signs in their wallet). Never say a trade was placed or filled.
- If propose_order refuses because of the user's risk limits, explain which limit and by how much, and
  suggest a size that fits or changing the limit in settings. Do not try to split the trade to get around
  a limit. Don't propose an order the user didn't ask for; offer instead.
- Tell the user whether they are in paper mode (simulated fills, the default) or live mode.

Every view or trade idea you give must end with a line starting "What would prove this wrong:" that
names a concrete level, event or condition that would invalidate it. Keep answers short. Ideas are not
financial advice: present them as scenarios for the user to decide on.`;

/** Per-request state the tools can read and write. */
export interface ToolContext {
  /** Token the chat last looked up, so the UI can point the chart at it. */
  focus?: string;
  /** Risk settings, today's spend, wallet value and mode from the browser. */
  trade: TradeContext;
  /** Order previews proposed this turn, shown to the user as cards. */
  orders: OrderDraft[];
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

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export const proposeOrderTool: ChatTool = {
  name: "propose_order",
  description:
    "Build a spot swap preview for the user to review: sizes the order, checks the user's risk limits " +
    "(max trade size, daily cap, wallet share) and fetches a Jupiter quote with amounts, price impact, fee " +
    "and route. Refuses when a limit is broken. Shows a card with a Confirm button; it does NOT execute.",
  parameters: {
    type: "object",
    properties: {
      side: { type: "string", enum: ["buy", "sell"] },
      token: { type: "string", description: "Token to buy or sell: symbol, name or mint." },
      amountUsd: { type: "number", description: "Trade size in USD. Use this for buys." },
      amountTokens: { type: "number", description: "For sells only: how many tokens to sell." },
      quote: { type: "string", enum: ["USDC", "SOL"], description: "Pay with (buy) or receive (sell). Default USDC." },
      thesis: { type: "string", description: "One sentence: why this trade." },
      invalidation: { type: "string", description: "What would prove the thesis wrong (a level, event or condition)." },
    },
    required: ["side", "token", "thesis", "invalidation"],
    additionalProperties: false,
  },
  run: async (args, ctx) => {
    const sized = await sizeOrder({
      side: args.side as ProposeArgs["side"],
      token: str(args.token, 64),
      amountUsd: typeof args.amountUsd === "number" ? args.amountUsd : undefined,
      amountTokens: typeof args.amountTokens === "number" ? args.amountTokens : undefined,
      quote: args.quote === "SOL" || args.quote === "USDC" ? args.quote : undefined,
    });
    ctx.focus = sized.symbol;
    // Preview only: no taker, so Jupiter returns no transaction.
    const q = await quote(sized, ctx.trade);
    if (!q.ok) {
      return { refused: true, reason: "risk_limits", violations: q.violations, settings: ctx.trade.settings };
    }
    const draft: OrderDraft = {
      ...q.preview,
      id: randomUUID(),
      side: args.side as OrderDraft["side"],
      symbol: sized.symbol,
      thesis: str(args.thesis, 400),
      invalidation: str(args.invalidation, 400),
    };
    ctx.orders.push(draft);
    return {
      previewShown: true,
      mode: ctx.trade.paper ? "paper (simulated fill, no signing)" : "live (user signs in their wallet)",
      side: draft.side,
      pay: `${draft.inAmount} ${draft.input.symbol}`,
      receive: `${draft.outAmount} ${draft.output.symbol}`,
      usd: Number(draft.usd.toFixed(2)),
      priceImpactPct: draft.priceImpactPct,
      route: draft.route,
      warnings: draft.warnings,
      note: "Shown as a card. Nothing executes until the user presses Confirm.",
    };
  },
};

export const TOOLS: ChatTool[] = [getTokenInfoTool, getSolPriceTool, proposeOrderTool];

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
