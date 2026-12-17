import { briefFor, parseProfile } from "@/lib/social/brief";

export const dynamic = "force-dynamic";

/** POST { topicId, profile } -> a brief on one topic for this trader. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { topicId?: unknown; profile?: unknown } | null;
  if (!body || typeof body.topicId !== "string" || body.topicId.length > 80) {
    return Response.json({ error: "Pass a topicId" }, { status: 400 });
  }
  try {
    const brief = await briefFor(body.topicId, parseProfile(body.profile));
    if (!brief) return Response.json({ error: "That topic has dropped out of the feed. Refresh." }, { status: 404 });
    return Response.json(brief);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Brief unavailable" }, { status: 502 });
  }
}
