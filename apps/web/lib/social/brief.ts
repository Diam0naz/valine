import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { confidenceOf, optionsFor, relevance, type Confidence, type Profile, type TradeOption } from "./model";
import { getSocial } from "./sources";

// A topic brief: what's happening, why it matters to this user, how far to trust it, what they
// could do, and what would prove it wrong. Confidence, relevance and the options are computed in
// lib/social/model from the evidence and the user's own habits; the fast model only writes the
// prose from those facts. If every model fails, a plain brief is built from the facts alone.

/** Tried in order: flash-lite is fastest, but returns 503 under load, so a second model backs it up. */
const GEMINI_MODELS = [process.env.PULSE_GEMINI_MODEL || process.env.JEV_GEMINI_MODEL || "gemini-3.5-flash-lite", "gemini-3.6-flash"];
const CLAUDE_MODEL = process.env.PULSE_CLAUDE_MODEL || process.env.JEV_CLAUDE_MODEL || "claude-haiku-5-5";
const TIMEOUT_MS = 10_000;

export const FACTS_ONLY = "facts only";

export interface Brief {
  topicId: string;
  headline: string;
  happening: string;
  forYou: string;
  wrongIf: string;
  confidence: Confidence;
  relevance: { score: number; why: string[] };
  options: TradeOption[];
  sentiment: string | null;
  model: string;
  at: string;
}

const SYSTEM = `You are Pulse, the fast analyst inside a Solana trading terminal. You write a short brief on one
topic that Crypto Twitter and crypto news are talking about, for one specific trader. You get the facts:
headlines with outlet and age, an attention series, the linked tokens' 24h moves, the market-wide Fear &
Greed index, a confidence level already computed from the evidence, and how this trader trades.

Reply with JSON:
- "headline": at most 9 words, the gist, no hype words.
- "happening": two sentences: what is being said, by whom (outlets, people named in coverage), and what
  the market is doing about it. Use only the facts given; say when coverage and price disagree.
- "forYou": one or two sentences on what it means for this trader's tokens and habits, and how much
  weight the confidence level deserves. Mention their usual size only if acting makes sense. If it
  doesn't touch their tokens, say so plainly.
- "wrongIf": one concrete condition that would show the attention was noise (a level, a fade in coverage,
  an event).
Never invent numbers, quotes or people. Never tell them a trade was placed. No disclaimers.`;

const SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string" },
    happening: { type: "string" },
    forYou: { type: "string" },
    wrongIf: { type: "string" },
  },
  required: ["headline", "happening", "forYou", "wrongIf"],
  additionalProperties: false,
};

type Prose = { headline: string; happening: string; forYou: string; wrongIf: string };

function parse(raw: string | undefined, model: string): Prose & { model: string } {
  const v = JSON.parse(raw ?? "") as Record<string, unknown>;
  const s = (k: string, max: number) => (typeof v[k] === "string" ? (v[k] as string).trim().slice(0, max) : "");
  const out = { headline: s("headline", 120), happening: s("happening", 600), forYou: s("forYou", 400), wrongIf: s("wrongIf", 300), model };
  if (!out.headline || !out.happening) throw new Error(`${model} returned an empty brief`);
  return out;
}

let gemini: GoogleGenAI | undefined;
async function viaGemini(prompt: string, model: string) {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
  gemini ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const res = await gemini.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    config: {
      systemInstruction: SYSTEM,
      responseMimeType: "application/json",
      responseJsonSchema: SCHEMA,
      maxOutputTokens: 600,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    },
  });
  return parse(res.text, model);
}

let claude: Anthropic | undefined;
async function viaClaude(prompt: string) {
  claude ??= new Anthropic({ maxRetries: 1 });
  const res = await claude.messages.create(
    {
      model: CLAUDE_MODEL,
      max_tokens: 1024,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: prompt }],
    },
    { timeout: TIMEOUT_MS },
  );
  if (res.stop_reason === "refusal") throw new Error(`${CLAUDE_MODEL} declined`);
  const text = res.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text;
  return parse(text, res.model);
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? "n/a" : `${x > 0 ? "+" : ""}${x.toFixed(1)}%`);
const ago = (ms: number) => {
  const h = (Date.now() - ms) / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))}m ago` : `${Math.round(h)}h ago`;
};

/** Cleans what the browser sends: the profile drives sizes, so it's clamped here too. */
export function parseProfile(v: unknown): Profile {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
  const rec = (x: unknown) =>
    Object.fromEntries(
      Object.entries(x && typeof x === "object" ? (x as Record<string, unknown>) : {})
        .filter(([k, n]) => k.length <= 40 && typeof n === "number" && Number.isFinite(n))
        .slice(0, 200)
        .map(([k, n]) => [k, Math.min(1000, Math.max(0, n as number))]),
    );
  return {
    tokens: rec(o.tokens),
    reads: rec(o.reads),
    trades: num(o.trades, 0, 1e6, 0),
    typicalUsd: o.typicalUsd === null ? null : num(o.typicalUsd, 0.01, 1e7, 0) || null,
    maxTradeUsd: num(o.maxTradeUsd, 1, 1e7, 50),
    paper: o.paper !== false,
    buyShare: o.buyShare === null ? null : num(o.buyShare, 0, 1, 0.5),
  };
}

const cache = new Map<string, { at: number; brief: Brief }>();
const CACHE_MS = 10 * 60_000;

export async function briefFor(topicId: string, profile: Profile): Promise<Brief | null> {
  const social = await getSocial();
  const topic = social.topics.find((t) => t.id === topicId);
  if (!topic) return null;
  const key = `${topicId}|${social.at}|${JSON.stringify(profile)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.brief;

  const main = topic.tokens[0];
  const market = main ? social.markets[main] ?? null : null;
  const now = Date.now();
  const confidence = confidenceOf(topic, market, now);
  const rel = relevance(topic, profile);
  const options = optionsFor(topic, confidence, profile, social.fearGreed);
  const fng = social.fearGreed;

  const prompt = [
    `Topic: ${topic.label} (${topic.kind})`,
    `Headlines (newest first):\n${topic.posts.map((p) => `- [${p.outlet}, ${ago(p.at)}] ${p.title}`).join("\n") || "- none: search interest only"}`,
    `Attention per hour, last 24h (oldest first): ${topic.series.join(" ")}; momentum ${topic.momentum ?? "n/a"} (last 6h vs the 18h before)`,
    topic.searchRank ? `CoinGecko trending search rank: #${topic.searchRank}` : "",
    topic.voices.length ? `People named in coverage: ${topic.voices.map((v) => `${v.name} (${v.role})`).join(", ")}` : "",
    `Linked tokens 24h: ${topic.tokens.map((t) => `${t} ${pct(social.markets[t]?.change24h)}`).join(", ") || "none"}`,
    fng ? `Fear & Greed: ${fng.value} (${fng.label}); 7 days ago ${fng.history.at(-8)?.value ?? "n/a"}` : "",
    `Confidence (computed): ${confidence.level}: ${confidence.reasons.join("; ")}`,
    `Trader: ${profile.paper ? "paper mode" : "live mode"}, ${profile.trades} filled trades, usual size ${profile.typicalUsd ? `$${Math.round(profile.typicalUsd)}` : "unknown"}, max trade $${profile.maxTradeUsd}; relevance ${rel.score.toFixed(2)}${rel.why.length ? ` (${rel.why.join("; ")})` : " (no overlap with their tokens)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  let prose: (Prose & { model: string }) | null = null;
  for (const model of GEMINI_MODELS) {
    try {
      prose = await viaGemini(prompt, model);
      break;
    } catch (e) {
      console.warn(`[social] ${model} failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    }
  }
  if (!prose) {
    try {
      prose = await viaClaude(prompt);
    } catch (e2) {
      console.warn(`[social] claude failed: ${(e2 instanceof Error ? e2.message : String(e2)).slice(0, 160)}`);
      prose = {
        headline: topic.posts[0]?.title.slice(0, 90) ?? `${topic.label} is trending in searches`,
        happening: `${topic.posts.length} stories from ${topic.outlets.join(", ") || "no outlets"}${topic.searchRank ? `; #${topic.searchRank} trending search` : ""}. ${topic.tokens.map((t) => `${t} ${pct(social.markets[t]?.change24h)} 24h`).join(", ")}`,
        forYou: rel.why.length ? `It ${rel.why.join(" and ")}.` : "It doesn't touch your tokens.",
        wrongIf: "coverage stops and the linked tokens give back the move.",
        model: FACTS_ONLY,
      };
    }
  }

  const brief: Brief = {
    topicId,
    ...prose,
    confidence,
    relevance: rel,
    options,
    sentiment: fng ? `${fng.value} ${fng.label}` : null,
    at: new Date().toISOString(),
  };
  // A facts-only brief isn't cached: the next request tries the models again.
  if (prose.model !== FACTS_ONLY) cache.set(key, { at: Date.now(), brief });
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  return brief;
}
