import "server-only";
import type { Candle, Timeframe } from "./chart/types";

/**
 * On-chain candles for any Solana token, from GeckoTerminal's public API (no key, ~30 calls a
 * minute per server). A token's candles come from its deepest pool, priced in USD. Pools are
 * cached for 30 minutes and candle pages for 15 seconds. Live polls (a few bars) are answered from
 * the latest full page when it's fresh, and after a 429 the server stops calling for a minute and
 * serves the last candles it has, so a grid of on-chain panes degrades to slightly stale, not blank.
 */

const BASE = "https://api.geckoterminal.com/api/v2/networks/solana";
const TIMEOUT_MS = 10_000;
const POOL_TTL = 30 * 60_000;
const CANDLE_TTL = 15_000;
const COOLDOWN_MS = 60_000;
/** How old the last good candles may be to stand in when GeckoTerminal is rate limiting. */
const STALE_OK_MS = 10 * 60_000;

const TF: Record<Timeframe, { unit: "minute" | "hour" | "day"; aggregate: number; group?: number }> = {
  "1m": { unit: "minute", aggregate: 1 },
  "5m": { unit: "minute", aggregate: 5 },
  "15m": { unit: "minute", aggregate: 15 },
  "1h": { unit: "hour", aggregate: 1 },
  "4h": { unit: "hour", aggregate: 4 },
  "1d": { unit: "day", aggregate: 1 },
  // GeckoTerminal has no weekly candles: group daily ones, weeks starting Monday like Binance.
  "1w": { unit: "day", aggregate: 1, group: 7 },
};

export class NoPoolError extends Error {}

let coolingUntil = 0;

async function get<T>(path: string): Promise<T> {
  if (Date.now() < coolingUntil) throw new Error("GeckoTerminal rate limit, try again in a minute.");
  const res = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (res.status === 404) throw new NoPoolError("GeckoTerminal doesn't know this token.");
  if (res.status === 429) {
    coolingUntil = Date.now() + COOLDOWN_MS;
    throw new Error("GeckoTerminal rate limit, try again in a minute.");
  }
  if (!res.ok) throw new Error(`GeckoTerminal ${res.status}`);
  return (await res.json()) as T;
}

const pools = new Map<string, { at: number; pool: Promise<string> }>();

/** The deepest pool where this mint is the base token. */
export function topPool(mint: string): Promise<string> {
  const hit = pools.get(mint);
  if (hit && Date.now() - hit.at < POOL_TTL) return hit.pool;
  const pool = get<{ data: { attributes: { address: string; reserve_in_usd: string }; relationships: { base_token: { data: { id: string } } } }[] }>(
    `/tokens/${mint}/pools?page=1`,
  ).then((r) => {
    const rows = r.data ?? [];
    const base = rows.filter((p) => p.relationships?.base_token?.data?.id === `solana_${mint}`);
    const best = (base.length ? base : rows).sort(
      (a, b) => Number(b.attributes.reserve_in_usd) - Number(a.attributes.reserve_in_usd),
    )[0];
    if (!best) throw new NoPoolError("No pool trades this token.");
    return best.attributes.address;
  });
  pool.catch(() => pools.delete(mint));
  pools.set(mint, { at: Date.now(), pool });
  return pool;
}

const pages = new Map<string, { at: number; candles: Promise<Candle[]> }>();
/** The newest candles seen per mint and timeframe, merged across pages, for polls and fallbacks. */
const latest = new Map<string, { at: number; candles: Candle[] }>();

function remember(id: string, fresh: Candle[]) {
  const old = latest.get(id)?.candles ?? [];
  const from = fresh[0]?.time ?? Infinity;
  const merged = [...old.filter((c) => c.time < from), ...fresh].slice(-1000);
  latest.set(id, { at: Date.now(), candles: merged });
}

/**
 * Up to `limit` candles ending at `before` (unix seconds, exclusive) or now, oldest first.
 * Prices are USD for the base token.
 */
export function onchainCandles(mint: string, tf: Timeframe, limit = 300, before?: number): Promise<Candle[]> {
  const id = `${mint}:${tf}`;
  const key = `${id}:${limit}:${before ?? "now"}`;
  const hit = pages.get(key);
  if (hit && (before !== undefined || Date.now() - hit.at < CANDLE_TTL)) return hit.candles;
  const last = latest.get(id);
  if (before === undefined && last && Date.now() - last.at < CANDLE_TTL && last.candles.length >= limit) {
    return Promise.resolve(last.candles.slice(-limit));
  }
  const spec = TF[tf];
  const want = Math.min(1000, limit * (spec.group ?? 1));
  const candles = topPool(mint).then(async (pool) => {
    const q = new URLSearchParams({
      aggregate: String(spec.aggregate),
      limit: String(want),
      currency: "usd",
      token: "base",
    });
    if (before !== undefined) q.set("before_timestamp", String(before));
    const r = await get<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(
      `/pools/${pool}/ohlcv/${spec.unit}?${q}`,
    );
    const rows = (r.data?.attributes?.ohlcv_list ?? [])
      .map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
      .filter((c) => before === undefined || c.time < before)
      .sort((a, b) => a.time - b.time);
    return spec.group ? groupWeeks(rows) : rows;
  });
  const result = candles.then(
    (c) => {
      if (before === undefined) remember(id, c);
      return c;
    },
    (e: unknown) => {
      pages.delete(key);
      const stale = latest.get(id);
      if (before === undefined && stale && Date.now() - stale.at < STALE_OK_MS && !(e instanceof NoPoolError)) {
        return stale.candles.slice(-limit);
      }
      throw e;
    },
  );
  pages.set(key, { at: Date.now(), candles: result });
  if (pages.size > 500) for (const k of [...pages.keys()].slice(0, 100)) pages.delete(k);
  return result;
}

/** Daily candles into Monday-start weeks. */
function groupWeeks(days: Candle[]): Candle[] {
  const out: Candle[] = [];
  for (const d of days) {
    // 1970-01-01 was a Thursday; shift so weeks start on Monday (00:00 UTC).
    const week = d.time - ((d.time / 86400 + 3) % 7) * 86400;
    const cur = out[out.length - 1];
    if (cur && cur.time === week) {
      cur.high = Math.max(cur.high, d.high);
      cur.low = Math.min(cur.low, d.low);
      cur.close = d.close;
      cur.volume += d.volume;
    } else {
      out.push({ ...d, time: week });
    }
  }
  return out;
}
