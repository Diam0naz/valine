import { toUnits } from "@valine/risk";
import { parseTradeContext, quote, tokenRefForMint } from "@/lib/orders";
import type { OrderPreview } from "@/lib/order-types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_LEGS = 10;

/** `amountRaw`: raw token units as an integer string (preferred). `amount`: a decimal, converted exactly. */
type LegIn = { inputMint: string; outputMint: string; amountRaw?: string; amount?: number };
export type LegOut =
  | { ok: true; preview: OrderPreview; transaction?: string | null; requestId?: string }
  | { ok: false; error: string; violations?: string[] };

/**
 * Quotes a batch of swaps (an exit to USDC, or one phase of a rebalance) so the wallet can sign
 * them all in one prompt. Each leg runs through the same risk rails and MEV guard as a single
 * order; exits into stables skip the size and daily rails. Legs are quoted one after another
 * (Jupiter's keyless limits), and each leg's worst case adds to today's loss before the next is checked.
 * Live mode returns unsigned transactions; the server never signs.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { legs?: unknown; trade?: unknown } | null;
  const legs = Array.isArray(body?.legs) ? (body!.legs as unknown[]) : [];
  const valid = (l: unknown): l is LegIn => {
    const o = l as Record<string, unknown>;
    return (
      !!o && typeof o.inputMint === "string" && ADDRESS_RE.test(o.inputMint) && typeof o.outputMint === "string" &&
      ADDRESS_RE.test(o.outputMint) &&
      ((typeof o.amountRaw === "string" && /^[1-9]\d{0,30}$/.test(o.amountRaw)) || (typeof o.amount === "number" && Number.isFinite(o.amount) && o.amount > 0))
    );
  };
  if (!legs.length || legs.length > MAX_LEGS || !legs.every(valid)) {
    return Response.json({ error: `Pass 1 to ${MAX_LEGS} legs of { inputMint, outputMint, amountRaw }` }, { status: 400 });
  }
  const trade = parseTradeContext(body?.trade);
  if (!trade.paper && !trade.taker) return Response.json({ error: "Connect a wallet to trade live, or turn paper mode on." }, { status: 400 });

  const out: LegOut[] = [];
  // Each leg's worst case adds to today's loss before the next leg is checked.
  let loss = BigInt(trade.lossTodayMicros);
  for (const leg of legs as LegIn[]) {
    try {
      const [input, output] = await Promise.all([tokenRefForMint(leg.inputMint), tokenRefForMint(leg.outputMint)]);
      const raw = leg.amountRaw ? BigInt(leg.amountRaw) : toUnits(leg.amount!, input.decimals);
      if (raw <= 0n) throw new Error("Amount too small.");
      const run = () => quote({ input, output, amountRaw: raw.toString() }, { ...trade, lossTodayMicros: loss.toString() }, trade.paper ? undefined : trade.taker!);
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
      if (q.preview.maxLossMicros) loss += BigInt(q.preview.maxLossMicros);
      out.push({ ok: true, preview: q.preview, ...(trade.paper ? {} : { transaction: q.order.transaction, requestId: q.order.requestId }) });
    } catch (e) {
      out.push({ ok: false, error: e instanceof Error ? e.message : "Quote failed" });
    }
  }
  return Response.json({ legs: out });
}
