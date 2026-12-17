import "server-only";

/**
 * The curated feed: Solana tokens worth a look right now, from Jupiter's trending, most-traded and
 * organic-score lists. Curated means a quality gate first (verified or high organic score, real
 * liquidity, no stablecoins), then ranking by a momentum signal, then one plain-language reason
 * per token. Rule-based, so the same inputs give the same feed, and the chat can explain any pick.
 */

const BASE = (process.env.JUPITER_API_BASE || "https://api.jup.ag").replace(/\/+$/, "");
const TTL_MS = 60_000;
const MIN_LIQUIDITY = 150_000;
const MIN_MCAP = 1_000_000;
const STABLES = new Set(["USDC", "USDT", "PYUSD", "USDS", "USDG", "FDUSD", "EURC", "USD1", "USDE", "USDH", "UXD", "DAI"]);

interface Stats {
  priceChange?: number;
  volumeChange?: number;
  buyVolume?: number;
  sellVolume?: number;
  buyOrganicVolume?: number;
  sellOrganicVolume?: number;
  numTraders?: number;
  numNetBuyers?: number;
  numOrganicBuyers?: number;
}
interface Raw {
  id: string;
  symbol: string;
  name: string;
  icon?: string;
  usdPrice?: number;
  mcap?: number;
  liquidity?: number;
  holderCount?: number;
  isVerified?: boolean;
  organicScore?: number;
  organicScoreLabel?: string;
  tags?: string[];
  audit?: { mintAuthorityDisabled?: boolean; freezeAuthorityDisabled?: boolean; topHoldersPercentage?: number };
  stats5m?: Stats;
  stats1h?: Stats;
  stats24h?: Stats;
  firstPool?: { createdAt?: string };
}

export interface FeedToken {
  mint: string;
  symbol: string;
  name: string;
  icon: string | null;
  price: number | null;
  change5m: number | null;
  change1h: number | null;
  change24h: number | null;
  volume1h: number | null;
  volume24h: number | null;
  liquidity: number | null;
  mcap: number | null;
  holders: number | null;
  verified: boolean;
  organic: string | null;
  tags: string[];
  /** Risks worth knowing before trading it. */
  flags: string[];
  /** Why it's in the feed, one line. */
  reason: string;
  score: number;
}

export interface FeedShelf {
  id: "trending" | "volume" | "organic" | "fresh";
  title: string;
  caption: string;
  tokens: FeedToken[];
}

export interface Feed {
  at: string;
  pick: FeedToken | null;
  shelves: FeedShelf[];
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const vol = (s?: Stats) => (s ? (n(s.buyVolume) ?? 0) + (n(s.sellVolume) ?? 0) : null);

async function list(path: string): Promise<Raw[]> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (process.env.JUPITER_API_KEY) headers["x-api-key"] = process.env.JUPITER_API_KEY;
  const res = await fetch(`${BASE}/tokens/v2/${path}`, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Jupiter ${path} ${res.status}`);
  const rows = (await res.json()) as unknown;
  return Array.isArray(rows) ? (rows as Raw[]) : [];
}

function fmtUsd(v: number): string {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

/** Quality gate: what keeps the feed from being a list of rugs. */
function passes(t: Raw): boolean {
  if (STABLES.has(t.symbol?.toUpperCase()) || t.tags?.includes("stablecoin")) return false;
  const trusted = t.isVerified === true || t.organicScoreLabel === "high";
  return trusted && (n(t.liquidity) ?? 0) >= MIN_LIQUIDITY && (n(t.mcap) ?? 0) >= MIN_MCAP;
}

function flagsOf(t: Raw): string[] {
  const f: string[] = [];
  if (t.audit?.mintAuthorityDisabled === false) f.push("mint authority on");
  if (t.audit?.freezeAuthorityDisabled === false) f.push("freeze authority on");
  const top = n(t.audit?.topHoldersPercentage);
  if (top !== null && top > 50) f.push(`top holders own ${top.toFixed(0)}%`);
  if (!t.isVerified) f.push("not verified");
  const created = t.firstPool?.createdAt ? Date.parse(t.firstPool.createdAt) : NaN;
  if (Number.isFinite(created) && Date.now() - created < 3 * 86400_000) f.push("pool under 3 days old");
  return f;
}

/** Momentum with conviction: price move, volume acceleration and real (organic) buyers. */
function scoreOf(t: Raw): number {
  const ch1h = n(t.stats1h?.priceChange) ?? 0;
  const volAccel = Math.max(0, Math.min(10, (n(t.stats1h?.volumeChange) ?? 0) / 100));
  const organic = (n(t.organicScore) ?? 0) / 100;
  const netBuyers = n(t.stats1h?.numNetBuyers) ?? 0;
  const traders = Math.max(1, n(t.stats1h?.numTraders) ?? 1);
  const v1h = Math.log10(1 + (vol(t.stats1h) ?? 0));
  return Number((Math.max(-5, Math.min(15, ch1h)) * 0.6 + volAccel * 1.5 + organic * 4 + (netBuyers / traders) * 6 + v1h).toFixed(2));
}

function reasonOf(t: Raw, shelf: FeedShelf["id"]): string {
  const bits: string[] = [];
  const ch1h = n(t.stats1h?.priceChange);
  const ch24 = n(t.stats24h?.priceChange);
  const accel = n(t.stats1h?.volumeChange);
  const v24 = vol(t.stats24h);
  if (shelf === "volume" && v24) bits.push(`${fmtUsd(v24)} traded in 24h`);
  if (ch1h !== null && Math.abs(ch1h) >= 1) bits.push(`${pct(ch1h)} in 1h`);
  else if (ch24 !== null) bits.push(`${pct(ch24)} in 24h`);
  if (accel !== null && accel >= 100) bits.push(`volume ${(1 + accel / 100).toFixed(1)}× the hour before`);
  const net = n(t.stats1h?.numNetBuyers);
  if (net !== null && net > 0) bits.push(`${net} more buyers than sellers`);
  if (shelf === "organic" || t.organicScoreLabel === "high") bits.push("organic flow high");
  return bits.slice(0, 3).join(" · ") || "steady flow";
}

function toToken(t: Raw, shelf: FeedShelf["id"]): FeedToken {
  return {
    mint: t.id,
    symbol: t.symbol,
    name: t.name,
    icon: t.icon ?? null,
    price: n(t.usdPrice),
    change5m: n(t.stats5m?.priceChange),
    change1h: n(t.stats1h?.priceChange),
    change24h: n(t.stats24h?.priceChange),
    volume1h: vol(t.stats1h),
    volume24h: vol(t.stats24h),
    liquidity: n(t.liquidity),
    mcap: n(t.mcap),
    holders: n(t.holderCount),
    verified: t.isVerified === true,
    organic: t.organicScoreLabel ?? null,
    tags: (t.tags ?? []).filter((x) => !/verified|community|strict|moonshot/.test(x)).slice(0, 3),
    flags: flagsOf(t),
    reason: reasonOf(t, shelf),
    score: scoreOf(t),
  };
}

let cache: { at: number; feed: Promise<Feed> } | null = null;

export function getFeed(): Promise<Feed> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.feed;
  const feed = build();
  feed.catch(() => (cache = null));
  cache = { at: Date.now(), feed };
  return feed;
}

async function build(): Promise<Feed> {
  // Sequential: keyless Jupiter allows about one call a second.
  const trending = await list("toptrending/1h?limit=60");
  const traded = await list("toptraded/24h?limit=60").catch(() => [] as Raw[]);
  const organic = await list("toporganicscore/1h?limit=60").catch(() => [] as Raw[]);

  const seen = new Set<string>();
  const shelf = (id: FeedShelf["id"], rows: Raw[], take: number, sort?: (a: FeedToken, b: FeedToken) => number) => {
    let out = rows.filter(passes).map((r) => toToken(r, id));
    if (sort) out = out.sort(sort);
    // A token shows once, on the first shelf that wants it.
    const here = new Set<string>();
    out = out.filter((t) => !seen.has(t.mint) && !here.has(t.mint) && here.add(t.mint)).slice(0, take);
    out.forEach((t) => seen.add(t.mint));
    return out;
  };

  const all = [...trending, ...traded, ...organic].filter(passes).map((r) => toToken(r, "trending"));
  const pick = all
    .filter((t) => t.flags.length === 0 && (t.change1h ?? 0) > 0)
    .sort((a, b) => b.score - a.score)[0] ?? null;
  if (pick) seen.add(pick.mint);

  const fresh = [...trending, ...traded, ...organic].filter((r) => {
    const created = r.firstPool?.createdAt ? Date.parse(r.firstPool.createdAt) : NaN;
    return Number.isFinite(created) && Date.now() - created < 14 * 86400_000;
  });

  const shelves: FeedShelf[] = [
    { id: "trending", title: "Moving now", caption: "trending in the last hour, ranked by momentum with real buyers", tokens: shelf("trending", trending, 8, (a, b) => b.score - a.score) },
    { id: "volume", title: "Where the money is", caption: "most traded in 24h", tokens: shelf("volume", traded, 8) },
    { id: "organic", title: "Organic flow", caption: "highest share of real, non-bot buyers", tokens: shelf("organic", organic, 8) },
    { id: "fresh", title: "New and verified", caption: "pools under two weeks old that pass the gate", tokens: shelf("fresh", fresh, 6) },
  ].filter((s) => s.tokens.length > 0) as FeedShelf[];

  return { at: new Date().toISOString(), pick: pick ? { ...pick, reason: `Top momentum score: ${pick.reason}` } : null, shelves };
}
