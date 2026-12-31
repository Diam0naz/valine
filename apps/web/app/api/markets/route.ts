import { getMarketsBook } from "@/lib/markets/book";

export const dynamic = "force-dynamic";

/** GET /api/markets -> tokenized stocks next to the real share price (read-only; nothing here trades). */
export async function GET() {
  try {
    return Response.json(await getMarketsBook());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Markets unavailable" }, { status: 502 });
  }
}
