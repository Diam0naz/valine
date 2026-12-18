import { NoMarketError, binancePair, fetchCandles } from "@/lib/candles";
import { NoPoolError, onchainCandles } from "@/lib/onchain";
import { parseMint, parseTimeframe } from "@/lib/terminal/model";

export const dynamic = "force-dynamic";

/**
 * GET /api/candles?mint=..&tf=1h&limit=300[&before=unix] -> { candles } from the token's top pool.
 * GET /api/candles?symbol=SOL&tf=1h&limit=300 -> the latest Binance candles (for settling paper records).
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const mint = parseMint(q.get("mint"));
  const tf = parseTimeframe(q.get("tf"));
  const limit = Math.min(1000, Math.max(1, Number(q.get("limit")) || 300));
  const symbol = q.get("symbol");
  if (symbol && !mint && tf && /^[A-Za-z0-9]{1,15}$/.test(symbol)) {
    try {
      return Response.json({ candles: await fetchCandles(binancePair(symbol), tf, limit) }, { headers: { "cache-control": "no-store" } });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: e instanceof NoMarketError ? 404 : 502 });
    }
  }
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
