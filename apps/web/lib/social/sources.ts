import "server-only";
import { buildTopics, type FearGreed, type Post, type Topic, type Trending } from "./model";
import { parseFeed } from "./parse";
import { getFeed } from "../feed";

// The free, keyless sources behind the attention feed. Each is fetched on its own with a timeout,
// cached, and served stale when it fails, so one dead source never blanks the feed. No X/Twitter:
// that needs a paid key, and a source can be added here behind the same Post shape.

const UA = "Mozilla/5.0 (compatible; valine-feed/0.1)";
const TIMEOUT_MS = 10_000;
const FRESH_MS = 5 * 60_000;
const STALE_MS = 60 * 60_000;

const NEWS: { outlet: string; url: string }[] = [
  { outlet: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/" },
  { outlet: "Decrypt", url: "https://decrypt.co/feed" },
  { outlet: "Cointelegraph", url: "https://cointelegraph.com/rss" },
  { outlet: "The Block", url: "https://www.theblock.co/rss.xml" },
];
/** Reddit often refuses server IPs (403/429); it's tried, and reported as unavailable when it does. */
const REDDIT = ["solana", "SolanaMemeCoins", "CryptoCurrency"];

/** CoinGecko ids for the majors, for 24h change when a topic links them. */
const CG_IDS: Record<string, string> = {
  BTC: "bitcoin", ETH: "ethereum", SOL: "solana", XRP: "ripple", DOGE: "dogecoin", BONK: "bonk", WIF: "dogwifcoin",
  JUP: "jupiter-exchange-solana", JTO: "jito-governance-token", PYTH: "pyth-network", RAY: "raydium", HYPE: "hyperliquid",
  ZEC: "zcash", LINK: "chainlink", ADA: "cardano", TRX: "tron", SUI: "sui", PENGU: "pudgy-penguins",
};

export interface Market {
  price: number | null;
  change24h: number | null;
}

export interface SourceStatus {
  name: string;
  ok: boolean;
  posts: number;
  note?: string;
}

export interface Social {
  at: string;
  fearGreed: FearGreed | null;
  trending: Trending[];
  topics: Topic[];
  markets: Record<string, Market>;
  sources: SourceStatus[];
}

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, load: () => Promise<T>): Promise<{ value: T | null; error?: string; stale?: boolean }> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return { value: hit.value as T };
  try {
    const value = await load();
    cache.set(key, { at: Date.now(), value });
    return { value };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (hit && Date.now() - hit.at < STALE_MS) return { value: hit.value as T, error, stale: true };
    return { value: null, error };
  }
}

/** One retry on a timeout or network error (this network drops connections under parallel load); none on an HTTP error. */
async function get(url: string, accept = "*/*", retry = true): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { "user-agent": UA, accept }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    if (!retry) throw e;
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 700));
    return get(url, accept, false);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function fearGreed(): Promise<FearGreed> {
  const d = (await (await get("https://api.alternative.me/fng/?limit=30", "application/json")).json()) as {
    data?: { value: string; value_classification: string; timestamp: string }[];
  };
  const rows = d.data ?? [];
  if (!rows.length) throw new Error("no data");
  return {
    value: Number(rows[0]!.value),
    label: rows[0]!.value_classification,
    history: rows.map((r) => ({ at: Number(r.timestamp) * 1000, value: Number(r.value) })).reverse(),
  };
}

async function trending(): Promise<Trending[]> {
  const d = (await (await get("https://api.coingecko.com/api/v3/search/trending", "application/json")).json()) as {
    coins?: { item: { symbol: string; name: string; data?: { price_change_percentage_24h?: { usd?: number } } } }[];
  };
  return (d.coins ?? []).map((c, i) => ({
    symbol: c.item.symbol.toUpperCase(),
    name: c.item.name,
    rank: i + 1,
    change24h: c.item.data?.price_change_percentage_24h?.usd ?? null,
  }));
}

async function majors(symbols: string[]): Promise<Record<string, Market>> {
  const ids = [...new Set(symbols.map((s) => CG_IDS[s]).filter(Boolean))];
  if (!ids.length) return {};
  const d = (await (
    await get(`https://api.coingecko.com/api/v3/simple/price?ids=${ids.sort().join(",")}&vs_currencies=usd&include_24hr_change=true`, "application/json")
  ).json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
  const out: Record<string, Market> = {};
  for (const [sym, id] of Object.entries(CG_IDS)) if (d[id]) out[sym] = { price: d[id].usd ?? null, change24h: d[id].usd_24h_change ?? null };
  return out;
}

let building: Promise<Social> | null = null;
let last: { at: number; value: Social } | null = null;

/** The attention snapshot: sources fetched in parallel, topics built, cached for five minutes. */
export function getSocial(): Promise<Social> {
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last.value);
  building ??= build()
    .then((v) => {
      last = { at: Date.now(), value: v };
      return v;
    })
    .finally(() => (building = null));
  return building;
}

async function build(): Promise<Social> {
  const [fng, trend, feed, ...feeds] = await Promise.all([
    cached("fng", fearGreed),
    cached("trending", trending),
    getFeed().catch(() => null),
    ...NEWS.map((n) => cached(`news:${n.outlet}`, async () => parseFeed(await (await get(n.url, "application/rss+xml, application/xml")).text(), "news", n.outlet))),
    ...REDDIT.map((r) =>
      cached(`reddit:${r}`, async () => parseFeed(await (await get(`https://www.reddit.com/r/${r}/new/.rss`, "application/atom+xml")).text(), "reddit", `r/${r}`, 25)),
    ),
  ]);
  const names = [...NEWS.map((n) => n.outlet), ...REDDIT.map((r) => `r/${r}`)];
  const sources: SourceStatus[] = [
    { name: "Fear & Greed", ok: !!fng.value, posts: 0, ...(fng.error && { note: fng.stale ? "stale" : fng.error }) },
    { name: "CoinGecko trending", ok: !!trend.value, posts: trend.value?.length ?? 0, ...(trend.error && { note: trend.stale ? "stale" : trend.error }) },
    ...feeds.map((f, i) => ({ name: names[i]!, ok: !!f.value, posts: f.value?.length ?? 0, ...(f.error && { note: f.stale ? "stale" : f.error }) })),
  ];
  const posts: Post[] = feeds.flatMap((f) => f.value ?? []);
  const now = Date.now();
  const topics = buildTopics(posts, trend.value ?? [], now);

  // 24h change for every linked token: Solana tokens from the curated feed, majors from CoinGecko,
  // trending coins from the trending list itself.
  const linked = [...new Set(topics.flatMap((t) => t.tokens))];
  const markets: Record<string, Market> = {};
  for (const t of trend.value ?? []) markets[t.symbol] = { price: null, change24h: t.change24h };
  for (const s of feed?.shelves ?? []) for (const t of s.tokens) markets[t.symbol.toUpperCase()] ??= { price: t.price, change24h: t.change24h };
  const m = await cached(`majors:${linked.filter((s) => CG_IDS[s]).sort().join(",")}`, () => majors(linked));
  Object.assign(markets, m.value ?? {});

  return { at: new Date(now).toISOString(), fearGreed: fng.value, trending: trend.value ?? [], topics, markets, sources };
}
