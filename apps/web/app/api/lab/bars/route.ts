import { dailyHistory } from "@/lib/lab/data";

export const dynamic = "force-dynamic";

/** GET /api/lab/bars?token=SOL -> the last 260 closed daily bars, for live rules (the three averages). */
export async function GET(req: Request) {
  const token = (new URL(req.url).searchParams.get("token") ?? "").trim().slice(0, 64);
  if (!token) return Response.json({ error: "Pass ?token=" }, { status: 400 });
  try {
    const h = await dailyHistory(token, 1);
    return Response.json({ bars: h.bars.slice(-260), source: h.source, symbol: h.symbol, mint: h.mint });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "No history" }, { status: 502 });
  }
}
