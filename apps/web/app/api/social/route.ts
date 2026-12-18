import { getSocial } from "@/lib/social/sources";

export const dynamic = "force-dynamic";

/** The attention snapshot: Fear & Greed, trending searches, CT topics with attention graphs, source health. */
export async function GET() {
  try {
    return Response.json(await getSocial());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Attention feed unavailable" }, { status: 502 });
  }
}
