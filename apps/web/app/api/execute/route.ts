import { stalePrice } from "@valine/risk";
import { executeOrder } from "@/lib/jupiter";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Forwards a transaction the user already signed in their wallet to Jupiter's /execute.
 * The server holds no keys and cannot sign or alter the transaction. A quote more than a minute
 * old is refused (the stale-price rail): the user gets a fresh quote and signs again.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { signedTransaction?: unknown; requestId?: unknown; quotedAt?: unknown } | null;
  const { signedTransaction, requestId, quotedAt } = body ?? {};
  if (
    typeof signedTransaction !== "string" || signedTransaction.length > 4_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signedTransaction) ||
    typeof requestId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(requestId)
  ) {
    return Response.json({ error: "Invalid execute request" }, { status: 400 });
  }
  const stale = stalePrice(typeof quotedAt === "string" ? Date.now() - Date.parse(quotedAt) : NaN);
  if (stale) return Response.json({ status: "Failed", refused: true, error: `Not sent: ${stale}` }, { status: 422 });
  try {
    const result = await executeOrder(signedTransaction, requestId);
    return Response.json(result, { status: result.status === "Success" ? 200 : 502 });
  } catch (err) {
    console.error("[execute]", err);
    return Response.json({ status: "Failed", error: err instanceof Error ? err.message : "Execute failed" }, { status: 502 });
  }
}
