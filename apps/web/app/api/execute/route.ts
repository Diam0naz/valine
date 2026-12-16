import { executeOrder } from "@/lib/jupiter";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Forwards a transaction the user already signed in their wallet to Jupiter's /execute.
 * The server holds no keys and cannot sign or alter the transaction.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { signedTransaction?: unknown; requestId?: unknown } | null;
  const { signedTransaction, requestId } = body ?? {};
  if (
    typeof signedTransaction !== "string" || signedTransaction.length > 4_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signedTransaction) ||
    typeof requestId !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(requestId)
  ) {
    return Response.json({ error: "Invalid execute request" }, { status: 400 });
  }
  try {
    const result = await executeOrder(signedTransaction, requestId);
    return Response.json(result, { status: result.status === "Success" ? 200 : 502 });
  } catch (err) {
    console.error("[execute]", err);
    return Response.json({ status: "Failed", error: err instanceof Error ? err.message : "Execute failed" }, { status: 502 });
  }
}
