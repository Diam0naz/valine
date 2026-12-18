import { parseTradeContext, quote, tokenRefForMint } from "@/lib/orders";

export const dynamic = "force-dynamic";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Called when the user presses Confirm on a preview card. Re-checks the risk rails
 * with the latest state and gets a fresh Jupiter order:
 * - paper mode: a fresh quote, which the browser records as a simulated fill;
 * - live mode: an unsigned transaction for the user's wallet to sign. The server never signs.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as {
    inputMint?: unknown;
    outputMint?: unknown;
    amountRaw?: unknown;
    trade?: unknown;
    wrongIf?: unknown;
  } | null;
  const { inputMint, outputMint, amountRaw } = body ?? {};
  if (
    typeof inputMint !== "string" || !ADDRESS_RE.test(inputMint) ||
    typeof outputMint !== "string" || !ADDRESS_RE.test(outputMint) ||
    typeof amountRaw !== "string" || !/^[1-9]\d{0,30}$/.test(amountRaw)
  ) {
    return Response.json({ error: "Invalid order" }, { status: 400 });
  }
  const trade = parseTradeContext(body?.trade);
  if (!trade.paper && !trade.taker) {
    return Response.json({ error: "Connect a wallet to trade live, or turn paper mode on." }, { status: 400 });
  }

  try {
    // Decimals and symbols come from Jupiter, not from the browser.
    const [input, output] = await Promise.all([tokenRefForMint(inputMint), tokenRefForMint(outputMint)]);
    const wrongIf = typeof body?.wrongIf === "number" && Number.isFinite(body.wrongIf) && body.wrongIf > 0 ? body.wrongIf : null;
    const q = await quote({ input, output, amountRaw }, trade, trade.paper ? undefined : trade.taker!, wrongIf);
    if (!q.ok) return Response.json({ refused: true, violations: q.violations }, { status: 422 });
    return Response.json({
      preview: q.preview,
      ...(trade.paper ? {} : { transaction: q.order.transaction, requestId: q.order.requestId }),
    });
  } catch (err) {
    console.error("[order]", err);
    return Response.json({ error: err instanceof Error ? err.message : "Order failed" }, { status: 502 });
  }
}
