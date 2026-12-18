import { randomUUID } from "node:crypto";
import type { OrderDraft, WatchOrder } from "@/lib/order-types";
import { parseTradeContext, quote, sizeOrder } from "@/lib/orders";

export const dynamic = "force-dynamic";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/**
 * Builds a preview card for an order a watch prepared: sized and quoted now, with the same risk
 * checks as the chat. Preview only (no taker), so nothing can be signed from this response.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { mint?: unknown; order?: Partial<WatchOrder>; trade?: unknown } | null;
  const o = body?.order;
  if (!body || typeof body.mint !== "string" || !ADDRESS_RE.test(body.mint) || !o || (o.side !== "buy" && o.side !== "sell")) {
    return Response.json({ error: "Invalid order" }, { status: 400 });
  }
  try {
    const trade = parseTradeContext(body.trade);
    const sized = await sizeOrder({
      side: o.side,
      token: body.mint,
      amountUsd: pos(o.amountUsd),
      amountTokens: pos(o.amountTokens),
      quote: o.quote === "SOL" || o.quote === "USDC" ? o.quote : undefined,
    });
    const q = await quote(sized, trade, undefined, pos(o.invalidationPrice) ?? null);
    if (!q.ok) return Response.json({ refused: true, violations: q.violations }, { status: 422 });
    const draft: OrderDraft = {
      ...q.preview,
      id: randomUUID(),
      side: o.side,
      symbol: sized.symbol,
      thesis: str(o.thesis, 400),
      invalidation: str(o.invalidation, 400),
      invalidationPrice: pos(o.invalidationPrice) ?? null,
    };
    return Response.json({ draft });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Couldn't build the order";
    return Response.json({ error: message }, { status: 502 });
  }
}
