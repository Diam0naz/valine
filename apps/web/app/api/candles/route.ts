import { NoPoolError, onchainCandles } from "@/lib/onchain";
import { parseMint, parseTimeframe } from "@/lib/terminal/model";

export const dynamic = "force-dynamic";

/** GET /api/candles?mint=..&tf=1h&limit=300[&before=unix] -> { candles } from the token's top pool. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const mint = parseMint(q.get("mint"));
  const tf = parseTimeframe(q.get("tf"));
  const limit = Math.min(1000, Math.max(1, Number(q.get("limit")) || 300));
  const before = q.get("before") ? Number(q.get("before")) : undefined;
  if (!mint || !tf || (before !== undefined && !(before > 0))) {
    return Response.json({ error: "Need mint, tf and an optional positive before." }, { status: 400 });
  }
  try {
    const candles = await onchainCandles(mint, tf, limit, before);
    return Response.json({ candles }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    const status = e instanceof NoPoolError ? 404 : 502;
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status });
  }
}
