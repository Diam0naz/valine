// The attention feed: what Crypto Twitter-style coverage is talking about, turned into topics with
// an attention graph, a confidence level worked out from the evidence, how much each topic matters
// to this user, and trade options sized from their own habits. Pure: the server builds topics from
// posts, the browser builds the profile, the tests run both. No model involved here; the model only
// writes the prose of a brief (lib/social/brief.ts).

/* --------------------------------------------------------------- types */

export type SourceKind = "news" | "reddit" | "farcaster";

export interface Post {
  id: string;
  source: SourceKind;
  /** CoinDesk, Decrypt, r/solana … */
  outlet: string;
  title: string;
  text: string;
  url: string;
  author?: string;
  /** ms */
  at: number;
}

export interface Trending {
  symbol: string;
  name: string;
  /** 1 = most searched on CoinGecko right now */
  rank: number;
  change24h: number | null;
}

export interface FearGreed {
  value: number;
  label: string;
  /** oldest first, daily */
  history: { at: number; value: number }[];
}

export interface Voice {
  name: string;
  role: string;
}

export interface Topic {
  id: string;
  kind: "narrative" | "token";
  label: string;
  /** Symbols linked to the topic (a token topic links itself). */
  tokens: string[];
  /** Attention per hour over the last 24h, oldest first (weighted post count). */
  series: number[];
  attention: number;
  /** Last 6h vs the 18h before, per hour: >1 heating up, <1 cooling. Null with too little data. */
  momentum: number | null;
  outlets: string[];
  voices: Voice[];
  /** Rank on CoinGecko's trending searches, when a linked token is there. */
  searchRank: number | null;
  posts: Pick<Post, "id" | "outlet" | "title" | "url" | "at" | "source">[];
}

export interface Confidence {
  level: "low" | "medium" | "high";
  score: number;
  reasons: string[];
}

/* -------------------------------------------------------- dictionaries */

/** CT narratives. Patterns match whole words, case-insensitive. */
export const NARRATIVES: { id: string; label: string; words: string[]; tokens?: string[] }[] = [
  { id: "memecoins", label: "Memecoins", words: ["memecoin", "memecoins", "meme coin", "meme coins", "pump.fun", "pumpfun", "bonk", "wif", "degen"] },
  { id: "launchpads", label: "Launchpads", words: ["launchpad", "launchpads", "token launch", "fair launch", "bonding curve", "pump.fun", "letsbonk", "believe app"] },
  { id: "ai-agents", label: "AI agents", words: ["ai agent", "ai agents", "agentic", "virtuals", "ai16z", "eliza"] },
  { id: "etf", label: "ETFs & institutions", words: ["etf", "etfs", "spot etf", "blackrock", "fidelity", "grayscale", "inflows", "outflows", "treasury company", "treasury firm"] },
  { id: "stablecoins", label: "Stablecoins", words: ["stablecoin", "stablecoins", "usdc", "usdt", "tether", "circle", "genius act", "pyusd"] },
  { id: "rwa", label: "Tokenized stocks & RWA", words: ["tokenized stock", "tokenized stocks", "tokenization", "tokenized", "rwa", "real-world asset", "real-world assets", "xstocks", "ondo"] },
  { id: "regulation", label: "Regulation", words: ["sec", "cftc", "regulator", "regulators", "regulation", "lawsuit", "sanctions", "mica", "senate", "congress"] },
  { id: "hacks", label: "Hacks & exploits", words: ["hack", "hacked", "exploit", "exploited", "drained", "stolen", "attacker", "rug", "rugpull", "rug pull", "scam"] },
  { id: "airdrops", label: "Airdrops", words: ["airdrop", "airdrops", "points program", "tge"] },
  { id: "macro", label: "Macro & rates", words: ["fed", "fomc", "rate cut", "rate hike", "interest rates", "inflation", "cpi", "dollar", "treasury yields", "recession"] },
  { id: "solana-eco", label: "Solana ecosystem", words: ["solana", "firedancer", "alpenglow", "jupiter", "jito", "raydium", "phantom", "helius", "pump.fun"], tokens: ["SOL"] },
  { id: "perps", label: "Perps & leverage", words: ["perp", "perps", "perpetuals", "liquidations", "liquidated", "open interest", "funding rate", "leverage", "hyperliquid"] },
  { id: "bitcoin", label: "Bitcoin", words: ["bitcoin", "btc", "saylor", "halving", "bitcoin miners"], tokens: ["BTC"] },
];

/** Names that map to a token symbol when they appear in text. */
export const TOKEN_NAMES: Record<string, string> = {
  bitcoin: "BTC",
  btc: "BTC",
  ether: "ETH",
  ethereum: "ETH",
  eth: "ETH",
  solana: "SOL",
  sol: "SOL",
  xrp: "XRP",
  dogecoin: "DOGE",
  doge: "DOGE",
  bonk: "BONK",
  dogwifhat: "WIF",
  jupiter: "JUP",
  jito: "JTO",
  pyth: "PYTH",
  raydium: "RAY",
  hyperliquid: "HYPE",
  zcash: "ZEC",
  chainlink: "LINK",
  cardano: "ADA",
  tron: "TRX",
  sui: "SUI",
  pengu: "PENGU",
};

/** Short names that are ordinary words too: only tokens when written in capitals. */
const SHOUTED = new Set(["sol", "eth", "btc", "doge", "sui", "tron"]);

/** People whose words move CT. Matched by name in coverage: "mentioned", not their own posts. */
export const VOICES: { name: string; aliases: string[]; role: string }[] = [
  { name: "Anatoly Yakovenko", aliases: ["anatoly yakovenko", "toly"], role: "Solana co-founder" },
  { name: "Mert Mumtaz", aliases: ["mert mumtaz"], role: "Helius CEO" },
  { name: "Vitalik Buterin", aliases: ["vitalik buterin", "vitalik"], role: "Ethereum co-founder" },
  { name: "Michael Saylor", aliases: ["michael saylor", "saylor"], role: "Strategy chairman" },
  { name: "Changpeng Zhao", aliases: ["changpeng zhao", "cz"], role: "Binance founder" },
  { name: "Brian Armstrong", aliases: ["brian armstrong"], role: "Coinbase CEO" },
  { name: "Larry Fink", aliases: ["larry fink"], role: "BlackRock CEO" },
  { name: "Jerome Powell", aliases: ["jerome powell", "powell"], role: "Fed chair" },
  { name: "Paul Atkins", aliases: ["paul atkins"], role: "SEC chair" },
  { name: "Donald Trump", aliases: ["donald trump", "trump"], role: "US president" },
  { name: "Elon Musk", aliases: ["elon musk", "musk"], role: "Tesla / X" },
  { name: "Arthur Hayes", aliases: ["arthur hayes"], role: "BitMEX co-founder" },
  { name: "Raj Gokal", aliases: ["raj gokal"], role: "Solana co-founder" },
  { name: "Jeremy Allaire", aliases: ["jeremy allaire"], role: "Circle CEO" },
  { name: "Paolo Ardoino", aliases: ["paolo ardoino"], role: "Tether CEO" },
];

/** A post must look like crypto to count: a token, a narrative, or one of these words. */
const CRYPTO_WORDS = ["crypto", "token", "tokens", "blockchain", "onchain", "on-chain", "defi", "web3", "wallet", "exchange", "altcoin", "altcoins", "nft", "nfts", "dex", "staking", "validator"];

/* ------------------------------------------------------------ matching */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (words: string[]) => new RegExp(`(?:^|[^a-z0-9$])(${words.map(escape).join("|")})(?![a-z0-9])`, "i");
const NARRATIVE_RES = NARRATIVES.map((n) => ({ ...n, re: wordRe(n.words) }));
const VOICE_RES = VOICES.map((v) => ({ ...v, re: wordRe(v.aliases) }));
const CRYPTO_RE = wordRe(CRYPTO_WORDS);
const NAME_RE = wordRe(Object.keys(TOKEN_NAMES));
const TICKER_RE = /\$([A-Za-z][A-Za-z0-9]{1,9})\b/g;

/** Symbols a text mentions: $TICKERs, known names, and any of `extra` (e.g. trending symbols) as $ or word. */
export function tokensIn(text: string, extra: string[] = []): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TICKER_RE)) out.add(m[1]!.toUpperCase());
  const names = new RegExp(NAME_RE.source, "gi");
  for (const m of text.matchAll(names)) {
    const word = m[1]!;
    const sym = TOKEN_NAMES[word.toLowerCase()];
    if (sym && (!SHOUTED.has(word.toLowerCase()) || word === word.toUpperCase())) out.add(sym);
  }
  for (const sym of extra) {
    if (sym.length >= 3 && new RegExp(`(?:^|[^A-Za-z0-9])\\$?${escape(sym)}(?![A-Za-z0-9])`).test(text)) out.add(sym.toUpperCase());
  }
  return [...out];
}

export function narrativesIn(text: string): string[] {
  return NARRATIVE_RES.filter((n) => n.re.test(text)).map((n) => n.id);
}

export function voicesIn(text: string): Voice[] {
  return VOICE_RES.filter((v) => v.re.test(text)).map(({ name, role }) => ({ name, role }));
}

/** CT-only: drop posts with no token, no narrative and no crypto word. */
export function isCrypto(text: string, extra: string[] = []): boolean {
  return CRYPTO_RE.test(text) || narrativesIn(text).length > 0 || tokensIn(text, extra).length > 0;
}

/* ------------------------------------------------------------- topics */

const HOUR = 3_600_000;
const SOURCE_WEIGHT: Record<SourceKind, number> = { news: 1, reddit: 0.6, farcaster: 0.8 };
/** Half-life of attention: a post counts half as much after this long. */
const HALF_LIFE_H = 8;

export function buildTopics(posts: Post[], trending: Trending[], now: number, opts: { minPosts?: number; max?: number } = {}): Topic[] {
  const minPosts = opts.minPosts ?? 2;
  const trendSyms = trending.map((t) => t.symbol.toUpperCase());
  const groups = new Map<string, { kind: Topic["kind"]; label: string; tokens: Set<string>; posts: Post[] }>();
  const group = (id: string, kind: Topic["kind"], label: string) => {
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { kind, label, tokens: new Set(), posts: [] }));
    return g;
  };

  const seen = new Set<string>();
  for (const p of posts) {
    if (now - p.at > 24 * HOUR || p.at > now + 5 * 60_000) continue;
    const key = p.title.toLowerCase().replace(/\W+/g, " ").trim();
    if (seen.has(key)) continue; // the same headline syndicated twice counts once
    seen.add(key);
    const text = `${p.title}\n${p.text}`;
    if (!isCrypto(text, trendSyms)) continue;
    const toks = tokensIn(text, trendSyms);
    for (const n of narrativesIn(text)) {
      const def = NARRATIVES.find((x) => x.id === n)!;
      const g = group(`n:${n}`, "narrative", def.label);
      g.posts.push(p);
      toks.forEach((t) => g.tokens.add(t));
      def.tokens?.forEach((t) => g.tokens.add(t));
    }
    for (const t of toks) {
      const g = group(`t:${t}`, "token", t);
      g.posts.push(p);
      g.tokens.add(t);
    }
  }

  // A trending search with no coverage is still attention: give it a topic of its own.
  for (const t of trending.slice(0, 7)) {
    const id = `t:${t.symbol.toUpperCase()}`;
    if (!groups.has(id)) groups.set(id, { kind: "token", label: t.symbol.toUpperCase(), tokens: new Set([t.symbol.toUpperCase()]), posts: [] });
  }

  const topics: Topic[] = [];
  for (const [id, g] of groups) {
    const rank = trending.find((t) => g.tokens.has(t.symbol.toUpperCase()))?.rank ?? null;
    if (g.posts.length < minPosts && !(g.kind === "token" && rank !== null && rank <= 7)) continue;
    const series = Array.from({ length: 24 }, () => 0);
    let attention = 0;
    for (const p of g.posts) {
      const ageH = (now - p.at) / HOUR;
      const w = SOURCE_WEIGHT[p.source];
      series[Math.min(23, 23 - Math.floor(ageH))]! += w;
      attention += w * Math.pow(0.5, ageH / HALF_LIFE_H);
    }
    // Search attention: the top trending search is worth about three fresh articles.
    if (rank !== null) attention += Math.max(0, 3.2 - rank * 0.2);
    const recent = series.slice(18).reduce((a, b) => a + b, 0) / 6;
    const before = series.slice(0, 18).reduce((a, b) => a + b, 0) / 18;
    const momentum = g.posts.length >= 3 ? (recent + 0.05) / (before + 0.05) : null;
    const voices = new Map<string, Voice>();
    g.posts.forEach((p) => voicesIn(`${p.title}\n${p.text}`).forEach((v) => voices.set(v.name, v)));
    topics.push({
      id,
      kind: g.kind,
      label: g.label,
      tokens: [...g.tokens].slice(0, 6),
      series: series.map((x) => Math.round(x * 10) / 10),
      attention: Math.round(attention * 100) / 100,
      momentum: momentum === null ? null : Math.round(momentum * 100) / 100,
      outlets: [...new Set(g.posts.map((p) => p.outlet))],
      voices: [...voices.values()],
      searchRank: rank,
      posts: g.posts
        .sort((a, b) => b.at - a.at)
        .slice(0, 6)
        .map(({ id: pid, outlet, title, url, at, source }) => ({ id: pid, outlet, title, url, at, source })),
    });
  }
  // Two topics built from the same stories are one topic: keep the narrative (the richer label).
  const byPosts = new Map<string, Topic>();
  for (const t of topics.sort((a, b) => (a.kind === b.kind ? b.attention - a.attention : a.kind === "narrative" ? -1 : 1))) {
    const sig = t.posts.length ? t.posts.map((p) => p.id).sort().join("|") : `search:${t.id}`;
    const kept = byPosts.get(sig);
    if (kept) kept.searchRank ??= t.searchRank;
    else byPosts.set(sig, t);
  }
  return [...byPosts.values()].sort((a, b) => b.attention - a.attention).slice(0, opts.max ?? 24);
}

/* --------------------------------------------------------- confidence */

/**
 * How far to trust a topic's signal, from the evidence alone: independent outlets, recency,
 * search attention, and whether the market agrees (a linked token moving). Never from the model.
 */
export function confidenceOf(topic: Topic, market: { change24h: number | null } | null, now: number): Confidence {
  let score = 0;
  const reasons: string[] = [];
  const outlets = topic.outlets.length;
  if (outlets >= 3) {
    score += 2;
    reasons.push(`${outlets} independent outlets`);
  } else if (outlets === 2) {
    score += 1;
    reasons.push("2 outlets");
  } else reasons.push(outlets === 1 ? "a single outlet" : "no coverage, search interest only");
  const newest = topic.posts[0]?.at;
  if (newest && now - newest < 3 * HOUR) {
    score += 1;
    reasons.push("covered in the last 3h");
  } else if (newest) reasons.push(`latest coverage ${Math.round((now - newest) / HOUR)}h ago`);
  if (topic.searchRank !== null && topic.searchRank <= 7) {
    score += 1;
    reasons.push(`#${topic.searchRank} trending search`);
  }
  let confirmed = false;
  if (market && market.change24h !== null) {
    const move = Math.abs(market.change24h);
    confirmed = move >= 5;
    if (confirmed) {
      score += 1;
      reasons.push(`price confirms: ${market.change24h > 0 ? "+" : ""}${market.change24h.toFixed(1)}% in 24h`);
    } else reasons.push(`price barely moving (${market.change24h > 0 ? "+" : ""}${market.change24h.toFixed(1)}% 24h)`);
  }
  if (topic.momentum !== null && topic.momentum >= 1.5) {
    score += 1;
    reasons.push("attention rising");
  } else if (topic.momentum !== null && topic.momentum < 0.7) {
    score -= 1;
    reasons.push("attention fading");
  }
  // High needs the market to agree: coverage alone, however loud, tops out at medium.
  if (score >= 4 && !confirmed) reasons.push("no price confirmation, so medium at most");
  return { level: score >= 4 && confirmed ? "high" : score >= 2 ? "medium" : "low", score, reasons };
}

/* ------------------------------------------------------- the user */

/** How this user trades, from the browser's journal, watchlist, positions and reading habits. */
export interface Profile {
  /** symbol -> weight (traded, watched, held) */
  tokens: Record<string, number>;
  /** topic id -> times the user dwelt on it */
  reads: Record<string, number>;
  trades: number;
  /** median filled trade, USD; null with no history */
  typicalUsd: number | null;
  maxTradeUsd: number;
  paper: boolean;
  /** share of filled trades that were buys */
  buyShare: number | null;
}

export interface ProfileInput {
  journal: { symbol: string; side: "buy" | "sell"; usd: number; status: string; at: number }[];
  watchlist: string[];
  holdings: string[];
  reads: Record<string, number>;
  maxTradeUsd: number;
  paper: boolean;
  now: number;
}

export function buildProfile(input: ProfileInput): Profile {
  const tokens: Record<string, number> = {};
  const add = (s: string, w: number) => (tokens[s.toUpperCase()] = (tokens[s.toUpperCase()] ?? 0) + w);
  const filled = input.journal.filter((e) => e.status === "filled");
  for (const e of filled) add(e.symbol, Math.pow(0.5, (input.now - e.at) / (14 * 24 * HOUR)) * 2);
  input.watchlist.forEach((s) => add(s, 0.5));
  input.holdings.forEach((s) => add(s, 1.5));
  const sizes = filled.map((e) => e.usd).sort((a, b) => a - b);
  const typicalUsd = sizes.length ? sizes[Math.floor(sizes.length / 2)]! : null;
  return {
    tokens,
    reads: input.reads,
    trades: filled.length,
    typicalUsd,
    maxTradeUsd: input.maxTradeUsd,
    paper: input.paper,
    buyShare: filled.length ? filled.filter((e) => e.side === "buy").length / filled.length : null,
  };
}

/** 0..1: how much a topic touches this user (their tokens, what they read). */
export function relevance(topic: Topic, p: Profile): { score: number; why: string[] } {
  const why: string[] = [];
  let score = 0;
  const mine = topic.tokens.filter((t) => p.tokens[t]);
  if (mine.length) {
    score += Math.min(0.7, mine.reduce((a, t) => a + p.tokens[t]!, 0) * 0.2);
    why.push(`touches ${mine.join(", ")} (${mine.some((t) => (p.tokens[t] ?? 0) >= 1.5) ? "you trade or hold it" : "on your watchlist"})`);
  }
  const reads = p.reads[topic.id] ?? 0;
  if (reads >= 2) {
    score += Math.min(0.3, reads * 0.05);
    why.push(`you've read this topic ${reads} times`);
  }
  return { score: Math.min(1, score), why };
}

/* --------------------------------------------------------- options */

export interface TradeOption {
  kind: "watch" | "starter" | "fade" | "overlay" | "wait" | "research";
  label: string;
  detail: string;
  /** What the chat is asked to do. Orders come back as cards the user confirms and signs. */
  prompt: string;
}

const round = (x: number) => (x >= 20 ? Math.round(x / 5) * 5 : Math.max(1, Math.round(x)));

/**
 * Concrete next steps for a topic, sized from the user's habits and capped by their limits.
 * Low confidence or extreme sentiment shrinks the size; "wait" is always an option.
 */
export function optionsFor(
  topic: Topic,
  conf: Confidence,
  p: Profile,
  fng: FearGreed | null,
  opts: { stockTokens?: string[] } = {},
): TradeOption[] {
  const out: TradeOption[] = [];
  const token = topic.tokens[0];
  const base = p.typicalUsd ?? Math.min(20, p.maxTradeUsd);
  const scale = conf.level === "high" ? 1 : conf.level === "medium" ? 0.5 : 0.25;
  const extreme = fng && (fng.value <= 20 || fng.value >= 80);
  const size = Math.min(p.maxTradeUsd, round(base * scale * (extreme ? 0.5 : 1)));
  const mode = p.paper ? "paper" : "live";
  const fading = topic.momentum !== null && topic.momentum < 0.7;

  if (token) {
    out.push({
      kind: "research",
      label: `Read the ${token} chart`,
      detail: "Technical read with levels drawn, before any trade.",
      prompt: `Do technical analysis on ${token} and draw it. Context: CT attention on "${topic.label}".`,
    });
    out.push({
      kind: "watch",
      label: `Alert on a ${token} breakout`,
      detail: "Jev watches the level; nothing trades.",
      prompt: `Find the nearest resistance on ${token} and tell me if it breaks it (set a watch). Context: "${topic.label}" is getting attention.`,
    });
    if (conf.level !== "low" && !fading) {
      out.push({
        kind: "starter",
        label: `Starter: $${size} of ${token} (${mode})`,
        detail: `${p.typicalUsd ? `half to all of your usual $${round(p.typicalUsd)}` : "small, no trade history yet"}, scaled by ${conf.level} confidence${extreme ? " and extreme sentiment" : ""}; your max is $${p.maxTradeUsd}.`,
        prompt: `Buy $${size} of ${token}. Thesis: CT attention on "${topic.label}" with ${conf.level} confidence (${conf.reasons.slice(0, 2).join(", ")}). Set the invalidation at the nearest support.`,
      });
    }
    if (fading && (p.tokens[token] ?? 0) >= 1.5) {
      out.push({
        kind: "fade",
        label: `Trim ${token}`,
        detail: "Attention on it is fading and you hold or trade it.",
        prompt: `Attention on ${token} is fading. Should I trim my position? Review it against my thesis first.`,
      });
    }
    if (opts.stockTokens?.includes(token)) {
      out.push({
        kind: "overlay",
        label: `Yield on ${token}`,
        detail: "See what holding it could earn, paper only.",
        prompt: `/yield ${token}`,
      });
    }
  }
  out.push({
    kind: "wait",
    label: "Wait",
    detail: fading ? "Attention is fading: late entries are where hype costs most." : conf.level === "low" ? "Too little evidence yet." : "Let price confirm first.",
    prompt: "",
  });
  return out;
}
