import { resolveToken } from "@/lib/jupiter";

export const dynamic = "force-dynamic";

/** GET /api/resolve?query=BONK -> { mint, symbol, name, verified } of the best Jupiter match. */
export async function GET(req: Request) {
  const query = new URL(req.url).searchParams.get("query")?.trim() ?? "";
  if (!query || query.length > 64) return Response.json({ error: "Need a query." }, { status: 400 });
  try {
    const found = await resolveToken(query);
    if (!found) return Response.json({ error: `No Solana token matches ${query}.` }, { status: 404 });
    const t = found.token;
    return Response.json({ mint: t.mint, symbol: t.symbol, name: t.name, verified: t.verified });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
