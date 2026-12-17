import { getYieldBook } from "@/lib/yield/kamino";

export const dynamic = "force-dynamic";

/** GET /api/yield -> the live rate book for tokenized stocks (Kamino xStocks market). */
export async function GET() {
  try {
    return Response.json(await getYieldBook());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Yield rates unavailable" }, { status: 502 });
  }
}
