import { parseTradeContext, quote, tokenRefForMint } from "@/lib/orders";
import type { OrderPreview } from "@/lib/order-types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_LEGS = 10;

type LegIn = { inputMint: string; outputMint: string; amount: number };
export type LegOut =
  | { ok: true; preview: OrderPreview; transaction?: string | null; requestId?: string }
  | { ok: false; error: string; violations?: string[] };

/**
 * Quotes a batch of swaps (an exit to USDC, or one phase of a rebalance) so the wallet can sign
 * them all in one prompt. Each leg runs through the same risk rails and MEV guard as a single
 * order; exits into stables skip the size and daily rails. Legs are quoted one after another
 * (Jupiter's keyless limits), and the daily spend accumulates across the batch's buys.
 * Live mode returns unsigned transactions; the server never signs.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { legs?: unknown; trade?: unknown } | null;
  const legs = Array.isArray(body?.legs) ? (body!.legs as unknown[]) : [];
  const valid = (l: unknown): l is LegIn => {
    const o = l as Record<string, unknown>;
    return (
      !!o && typeof o.inputMint === "string" && ADDRESS_RE.test(o.inputMint) && typeof o.outputMint === "string" &&
      ADDRESS_RE.test(o.outputMint) && typeof o.amount === "number" && Number.isFinite(o.amount) && o.amount > 0
    );
  };
  if (!legs.length || legs.length > MAX_LEGS || !legs.every(valid)) {
    return Response.json({ error: `Pass 1 to ${MAX_LEGS} legs of { inputMint, outputMint, amount }` }, { status: 400 });
  }
  const trade = parseTradeContext(body?.trade);
  if (!trade.paper && !trade.taker) return Response.json({ error: "Connect a wallet to trade live, or turn paper mode on." }, { status: 400 });

  const out: LegOut[] = [];
  let spent = trade.spentTodayUsd;
  for (const leg of legs as LegIn[]) {
    try {
      const [input, output] = await Promise.all([tokenRefForMint(leg.inputMint), tokenRefForMint(leg.outputMint)]);
      const raw = Math.floor(leg.amount * 10 ** input.decimals);
      if (!Number.isSafeInteger(raw) || raw <= 0) throw new Error("Amount too small or too large.");
      const run = () => quote({ input, output, amountRaw: String(raw) }, { ...trade, spentTodayUsd: spent }, trade.paper ? undefined : trade.taker!);
      // Keyless Jupiter rate-limits bursts: one retry after a pause before giving up on a leg.
      const q = await run().catch(async (e: unknown) => {
        if (!/429|Too many/i.test(e instanceof Error ? e.message : String(e))) throw e;
        await new Promise((r) => setTimeout(r, 1500));
        return run();
      });
      if (!q.ok) {
        out.push({ ok: false, error: "Refused by your risk limits.", violations: q.violations });
        continue;
      }
      if (!q.preview.riskExempt) spent += q.preview.usd;
      out.push({ ok: true, preview: q.preview, ...(trade.paper ? {} : { transaction: q.order.transaction, requestId: q.order.requestId }) });
    } catch (e) {
      out.push({ ok: false, error: e instanceof Error ? e.message : "Quote failed" });
    }
  }
  return Response.json({ legs: out });
}
