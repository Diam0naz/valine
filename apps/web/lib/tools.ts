import "server-only";
import { getSolPrice } from "@valine/price";
import { randomUUID } from "node:crypto";
import { getPrices, resolveToken } from "./jupiter";
import { checkWatchLevel, reviewTrade } from "@valine/risk";
import type { JournalDigest, OrderDraft, TradeContext, Watch, WatchOrder } from "./order-types";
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
- When the invalidation is a price level for the traded token, also pass invalidationPrice (USD), so the
  journal can check the thesis later.

Watchers:
- "Tell me if SOL drops below $180" -> create_watch. "...and have a $20 buy ready" -> create_watch with
  an order. A watch only alerts the user in the app (while it is open) and, if it carries an order,
  prepares a preview card when it fires. It never trades. Say both of these when you set one.
- If create_watch refuses because the price is already past the level, say so and ask what they meant.

Reviewing trades:
- "How are my trades doing?" / "review my trades" -> review_trades. Report each trade's P&L since entry
  and whether its thesis held or was invalidated, then a one-line summary. Be honest about losers.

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
  /** Watches created this turn; the browser stores and runs them. */
  watches: Watch[];
  /** The user's recent filled trades, from the browser's journal. */
  journal: JournalDigest[];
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
const positive = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const MAX_WATCHES_PER_TURN = 5;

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
      invalidationPrice: {
        type: "number",
        description: "Optional: the token's USD price at which the thesis is wrong (below it for a buy, above it for a sell).",
      },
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
      invalidationPrice: positive(args.invalidationPrice),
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

export const createWatchTool: ChatTool = {
  name: "create_watch",
  description:
    "Set a price watcher on a Solana token: alert the user when its USD price crosses a level, and optionally " +
    "prepare an order card (same risk checks, user still confirms and signs) when it fires. Runs in the " +
    "user's browser while the app is open. Refuses a level the price has already crossed.",
  parameters: {
    type: "object",
    properties: {
      token: { type: "string", description: "Symbol, name or mint." },
      direction: {
        type: "string",
        enum: ["above", "below"],
        description: "Fire when the price rises to or above, or falls to or below, the level.",
      },
      level: { type: "number", description: "USD price level." },
      note: { type: "string", description: "Short reason for the watch, shown with the alert." },
      order: {
        type: "object",
        description: "Optional order to prepare when the watch fires.",
        properties: {
          side: { type: "string", enum: ["buy", "sell"] },
          amountUsd: { type: "number", description: "Size in USD (buys)." },
          amountTokens: { type: "number", description: "Tokens to sell (sells only)." },
          quote: { type: "string", enum: ["USDC", "SOL"] },
          thesis: { type: "string" },
          invalidation: { type: "string" },
          invalidationPrice: { type: "number" },
        },
        required: ["side", "thesis", "invalidation"],
      },
    },
    required: ["token", "direction", "level"],
    additionalProperties: false,
  },
  run: async (args, ctx) => {
    if (ctx.watches.length >= MAX_WATCHES_PER_TURN) return { error: "Too many watches in one message." };
    const direction = args.direction === "above" || args.direction === "below" ? args.direction : null;
    const level = positive(args.level);
    if (!direction || level === null) return { error: "direction must be above or below, and level a positive price." };
    const query = str(args.token, 64);
    const found = await resolveToken(query);
    if (!found) return { error: `No Solana token found for "${query}".` };
    const { mint, symbol } = found.token;
    const live = (await getPrices([mint]).catch(() => ({}) as Record<string, number>))[mint] ?? null;
    const problem = checkWatchLevel(direction, level, live ?? NaN);
    if (problem) return { refused: true, reason: problem, livePrice: live };

    let order: WatchOrder | undefined;
    const o = args.order as Record<string, unknown> | undefined;
    if (o && (o.side === "buy" || o.side === "sell")) {
      const amountUsd = positive(o.amountUsd);
      const amountTokens = positive(o.amountTokens);
      if ((amountUsd === null) === (amountTokens === null)) {
        return { error: "The watch's order needs exactly one of amountUsd or amountTokens." };
      }
      if (amountUsd !== null && amountUsd > ctx.trade.settings.maxTradeUsd) {
        return {
          refused: true,
          reason: `$${amountUsd} is over the user's max trade size of $${ctx.trade.settings.maxTradeUsd}.`,
        };
      }
      order = {
        side: o.side,
        ...(amountUsd !== null && { amountUsd }),
        ...(amountTokens !== null && { amountTokens }),
        ...((o.quote === "USDC" || o.quote === "SOL") && { quote: o.quote }),
        thesis: str(o.thesis, 400),
        invalidation: str(o.invalidation, 400),
        invalidationPrice: positive(o.invalidationPrice),
      };
    }
    ctx.focus = symbol;
    const watch: Watch = {
      id: randomUUID(),
      mint,
      symbol,
      direction,
      level,
      priceAtCreate: live,
      note: str(args.note, 200),
      createdAt: Date.now(),
      triggeredAt: null,
      ...(order && { order }),
    };
    ctx.watches.push(watch);
    return {
      watching: `${symbol} ${direction} $${level}`,
      livePrice: live,
      preparesOrder: order
        ? `${order.side} ${order.amountUsd ? `$${order.amountUsd}` : `${order.amountTokens} ${symbol}`}`
        : null,
      note: "Saved in the user's browser. Alerts only while the app is open; an order is a preview to confirm, never automatic.",
    };
  },
};

export const reviewTradesTool: ChatTool = {
  name: "review_trades",
  description:
    "Review the user's recent filled trades from their journal against live prices: P&L since entry for each, " +
    "and whether its thesis still holds or the invalidation level was hit.",
  parameters: {
    type: "object",
    properties: { symbol: { type: "string", description: "Optional: only trades in this token." } },
    additionalProperties: false,
  },
  run: async (args, ctx) => {
    const only = str(args.symbol, 20).toUpperCase();
    const trades = ctx.journal.filter((t) => !only || t.symbol.toUpperCase() === only);
    if (trades.length === 0) return { trades: [], note: "No filled trades with a recorded entry price in the journal yet." };
    const marks = await getPrices(trades.map((t) => t.mint));
    return {
      checkedAt: new Date().toISOString(),
      trades: trades.map((t) => {
        const mark = marks[t.mint] ?? null;
        const r = reviewTrade({
          side: t.side,
          entryPrice: t.entryPrice,
          mark,
          invalidationPrice: t.invalidationPrice,
          alreadyInvalidated: t.invalidated,
        });
        return {
          symbol: t.symbol,
          side: t.side,
          mode: t.mode,
          at: new Date(t.at).toISOString(),
          usd: Number(t.usd.toFixed(2)),
          entryPrice: t.entryPrice,
          price: mark,
          pnlPct: r.pnlPct === null ? null : Number(r.pnlPct.toFixed(2)),
          verdict: r.verdict,
          thesis: t.thesis,
          invalidation: t.invalidation,
        };
      }),
    };
  },
};

export const TOOLS: ChatTool[] = [getTokenInfoTool, getSolPriceTool, proposeOrderTool, createWatchTool, reviewTradesTool];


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
