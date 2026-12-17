import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProfile, buildTopics, confidenceOf, isCrypto, narrativesIn, optionsFor, relevance, tokensIn, voicesIn, type Post } from "./model.ts";

const NOW = Date.parse("2026-12-17T12:00:00Z");
const H = 3_600_000;
const post = (id: string, outlet: string, title: string, hoursAgo: number, text = ""): Post => ({
  id, source: "news", outlet, title, text, url: `https://x.test/${id}`, at: NOW - hoursAgo * H,
});

test("tokens, narratives and voices from text; CT-only filter", () => {
  assert.deepEqual(tokensIn("Bitcoin reclaims $45,000 as $BONK and Solana rally").sort(), ["BONK", "BTC", "SOL"].sort());
  assert.deepEqual(tokensIn("el sol brilla"), [], "lower-case 'sol' is not SOL");
  assert.deepEqual(tokensIn("SOL and ETH bounce"), ["SOL", "ETH"]);
  assert.deepEqual(tokensIn("Notcoin tops searches", ["NOT", "PENGU"]), [], "a 3-letter trending symbol must stand alone");
  assert.deepEqual(tokensIn("NOT pumps 20%", ["NOT"]), ["NOT"]);
  assert.ok(narrativesIn("Pump.fun rival launchpad hits record").includes("launchpads"));
  assert.deepEqual(voicesIn("Saylor says Strategy keeps buying").map((v) => v.name), ["Michael Saylor"]);
  assert.equal(isCrypto("GPT model can read lips"), false);
  assert.equal(isCrypto("Exchange hacked, $40m drained"), true);
});

test("topics: grouped, syndicated duplicates counted once, attention decays, trending search adds a topic", () => {
  const posts = [
    post("1", "CoinDesk", "Memecoin mania: BONK and WIF lead", 1),
    post("2", "Decrypt", "Memecoins rally as pump.fun volume doubles", 2),
    post("3", "The Block", "Memecoin traders pile into $BONK", 3),
    post("3b", "Cointelegraph", "Memecoin traders pile into $BONK", 3),
    post("4", "CoinDesk", "Memecoin season? Analysts doubt it", 20),
    post("5", "Decrypt", "AI lab ships new model", 1),
  ];
  const topics = buildTopics(posts, [{ symbol: "PENGU", name: "Pudgy Penguins", rank: 1, change24h: 12 }], NOW);
  const meme = topics.find((t) => t.id === "n:memecoins")!;
  assert.equal(meme.posts.length, 4, "duplicate headline counted once");
  assert.deepEqual(meme.outlets.sort(), ["CoinDesk", "Decrypt", "The Block"]);
  assert.ok(meme.momentum! > 1, "most coverage is recent");
  assert.equal(meme.series.length, 24);
  assert.ok(topics.some((t) => t.id === "t:BONK"));
  assert.ok(topics.some((t) => t.id === "t:PENGU" && t.searchRank === 1), "trending search without coverage");
  assert.ok(!topics.some((t) => t.label.includes("AI")), "non-crypto news dropped");
});

test("confidence comes from evidence; options are sized from the user's habits and limits", () => {
  const posts = [post("1", "A", "Memecoin $BONK rips", 1), post("2", "B", "Memecoins: $BONK leads", 2), post("3", "C", "BONK memecoin volume", 2.5)];
  const topic = buildTopics(posts, [], NOW).find((t) => t.tokens[0] === "BONK");
  assert.equal(topic!.id, "n:memecoins", "same stories as the BONK topic: one topic, the narrative");
  const conf = confidenceOf(topic!, { change24h: 14 }, NOW);
  assert.equal(conf.level, "high");
  assert.ok(conf.reasons.some((r) => r.includes("3 independent outlets")));
  assert.equal(confidenceOf(topic!, { change24h: 0.4 }, NOW).level, "medium", "price not confirming");

  const profile = buildProfile({
    journal: [
      { symbol: "BONK", side: "buy", usd: 40, status: "filled", at: NOW - 24 * H },
      { symbol: "SOL", side: "buy", usd: 60, status: "filled", at: NOW - 48 * H },
      { symbol: "SOL", side: "sell", usd: 20, status: "failed", at: NOW },
    ],
    watchlist: ["JUP"],
    holdings: [],
    reads: { "n:memecoins": 3 },
    maxTradeUsd: 50,
    paper: true,
    now: NOW,
  });
  assert.equal(profile.trades, 2);
  assert.equal(profile.typicalUsd, 60);
  const rel = relevance(topic!, profile);
  assert.ok(rel.score > 0.3 && rel.why.length === 2);

  const starter = optionsFor(topic!, conf, profile, { value: 50, label: "Neutral", history: [] }).find((o) => o.kind === "starter")!;
  assert.match(starter.label, /\$50 of BONK \(paper\)/, "high confidence: usual size, capped at the max");
  const fearful = optionsFor(topic!, conf, profile, { value: 8, label: "Extreme Fear", history: [] }).find((o) => o.kind === "starter")!;
  assert.match(fearful.label, /\$30 of BONK/, "extreme sentiment halves it");
  const low = optionsFor(topic!, { level: "low", score: 0, reasons: [] }, profile, null);
  assert.ok(!low.some((o) => o.kind === "starter"), "no starter on low confidence");
  assert.equal(low.at(-1)!.kind, "wait");
});
