import { narrate } from "@/lib/jev/narrate";

export const dynamic = "force-dynamic";

const lines = (v: unknown, max: number) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max).map((s) => s.slice(0, 300)) : [];

/** Jev's take on a burst of signals: POST {events, terminal?, plans?} -> {take, priority, model}. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { events?: unknown; terminal?: unknown; plans?: unknown } | null;
  const events = lines(body?.events, 12);
  if (!events.length) return Response.json({ error: "No events" }, { status: 400 });
  try {
    const take = await narrate({
      events,
      terminal: typeof body?.terminal === "string" ? body.terminal.slice(0, 600) : undefined,
      plans: lines(body?.plans, 10),
    });
    return Response.json(take);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Jev is unavailable" }, { status: 502 });
  }
}
