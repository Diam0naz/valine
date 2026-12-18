import { getPrices } from "@/lib/jupiter";

export const dynamic = "force-dynamic";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_MINTS = 50;
/** Prices younger than this are served from memory: keyless Jupiter allows about one call per two seconds. */
const FRESH_MS = 15_000;
/** If Jupiter fails (often a 429), serve cached prices up to this old rather than nothing. */
const STALE_MS = 5 * 60_000;

const cache = new Map<string, { price: number; at: number }>();

/** The freshest a caller may ask for (?maxAge=seconds): on-chain chart ticks use 4. */
const MIN_FRESH_MS = 4_000;

/** Live USD prices for up to 50 mints (Jupiter Price API), cached briefly. Used by watchers, the journal and chart ticks. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const mints = [...new Set((q.get("mints") ?? "").split(",").filter(Boolean))];
  const maxAge = Number(q.get("maxAge"));
  const freshMs = maxAge > 0 ? Math.max(MIN_FRESH_MS, Math.min(FRESH_MS, maxAge * 1000)) : FRESH_MS;
  if (mints.length === 0 || mints.length > MAX_MINTS || !mints.every((m) => ADDRESS_RE.test(m))) {
    return Response.json({ error: `Pass 1 to ${MAX_MINTS} comma-separated mint addresses as ?mints=` }, { status: 400 });
  }

  const now = Date.now();
  const missing = mints.filter((m) => !(now - (cache.get(m)?.at ?? 0) < freshMs));
  let failed = false;
  if (missing.length > 0) {
    try {
      const fresh = await getPrices(missing);
      for (const [mint, price] of Object.entries(fresh)) cache.set(mint, { price, at: now });
    } catch (err) {
      failed = true;
      console.warn("[prices] Jupiter failed, serving cached prices:", err instanceof Error ? err.message : err);
    }
  }

  const prices: Record<string, number> = {};
  let oldest = now;
  for (const m of mints) {
    const hit = cache.get(m);
    if (hit && now - hit.at < STALE_MS) {
      prices[m] = hit.price;
      oldest = Math.min(oldest, hit.at);
    }
  }
  if (failed && Object.keys(prices).length === 0) {
    return Response.json({ error: "Price lookup failed" }, { status: 502 });
  }
  return Response.json({ prices, at: oldest });
}
