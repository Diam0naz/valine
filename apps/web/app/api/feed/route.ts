import { getFeed } from "@/lib/feed";

export const dynamic = "force-dynamic";

/** GET /api/feed -> the curated feed (cached for a minute). */
export async function GET() {
  try {
    return Response.json(await getFeed(), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
