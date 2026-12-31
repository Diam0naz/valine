// The chat's model router: which model answers a message. Pure (time is passed in), so it can be
// tested; lib/models/sources.ts fills it with live model lists and lib/chat.ts runs the choice.
//
// Every message is sorted into a scenario (a quick command, a deeper analysis, or one with
// pictures), and every model that is free and up is scored for it: strength for analysis, speed
// for quick asks, and its record from real answers (how often it worked, how fast). A model that
// fails is rested for a while that depends on why: a busy model for minutes, a model the key
// can't use for free for hours.

export type ProviderId = "gemini" | "openrouter" | "groq" | "nvidia" | "claude";

export interface Candidate {
  provider: ProviderId;
  model: string;
  /** costs nothing to call (Claude is the paid fallback) */
  free: boolean;
  vision: boolean;
  tools: boolean;
  /** 0-10, from what the model is (size, tier, version) */
  strength: number;
}

export type Scenario = "quick" | "deep" | "vision";

const DEEP_RE =
  /\b(analy[sz]|backtest|strateg|compare|why|explain|pattern|setup|risk|plan|level|support|resistance|trend|indicator|should i|entry|exit|review|walk.?forward|thesis|outlook|breakout|divergence|signal|portfolio|rebalance)/i;

/** What kind of answer a message needs. */
export function scenarioOf(text: string, images: number): Scenario {
  if (images > 0) return "vision";
  if (text.length > 280 || DEEP_RE.test(text)) return "deep";
  return "quick";
}

/** A rough strength from a model's id: its size, its tier and, for Gemini, its version. */
export function strengthOf(id: string): number {
  const s = id.toLowerCase();
  let score = 4;
  // Parameter count: the largest "<n>b" in the id (a MoE's active count is smaller, so max wins).
  const sizes = [...s.matchAll(/(?:^|[^a-z])(\d+(?:\.\d+)?)b\b/g)].map((m) => Number(m[1]));
  if (sizes.length) score = 2 + Math.min(6, Math.log2(Math.max(...sizes)) * 0.75);
  if (/\b(ultra|pro|max|large|opus)\b/.test(s.replace(/[-_/:]/g, " "))) score += 2;
  else if (/\b(super|plus|medium|flash|sonnet)\b/.test(s.replace(/[-_/:]/g, " "))) score += 1;
  if (/\b(lite|mini|small|nano|tiny|lightning|haiku|fast|instant)\b/.test(s.replace(/[-_/:]/g, " "))) score -= 1.5;
  const gem = /gemini-(\d+(?:\.\d+)?)/.exec(s);
  if (gem) score += (Number(gem[1]) - 3) * 1.2;
  if (/\b(reason|thinking|r1)\b/.test(s.replace(/[-_/:]/g, " "))) score += 0.5;
  return Math.max(0, Math.min(10, score));
}

/* ------------------------------------------------------------- health */

export type FailureKind =
  /** the key is missing or wrong for this provider */
  | "auth"
  /** the key has no free quota for this model at all */
  | "not_free"
  /** rate limited for now */
  | "rate"
  /** the free quota is used up for a while (often until the day resets) */
  | "quota"
  /** the request is bigger than this model's free limit allows */
  | "too_large"
  /** overloaded, timed out or a server error */
  | "busy"
  /** the model can't take the request (tools, images) */
  | "unsupported"
  | "other";

/** How long a model rests after a failure of each kind. */
export const REST_MS: Record<FailureKind, number> = {
  auth: 60 * 60_000,
  not_free: 6 * 60 * 60_000,
  rate: 2 * 60_000,
  quota: 30 * 60_000,
  too_large: 30 * 60_000,
  busy: 3 * 60_000,
  unsupported: 12 * 60 * 60_000,
  other: 10 * 60_000,
};

export interface ModelRecord {
  /** smoothed share of attempts that worked, 0-1 */
  ok: number;
  /** smoothed ms for a whole answer, tools included; null before the first answer */
  ms: number | null;
  restUntil: number;
  lastFailure?: FailureKind;
  answers: number;
  failures: number;
}

const fresh = (): ModelRecord => ({ ok: 0.8, ms: null, restUntil: 0, answers: 0, failures: 0 });
export const keyOf = (c: Pick<Candidate, "provider" | "model">) => `${c.provider}:${c.model}`;

export class ModelHealth {
  private records = new Map<string, ModelRecord>();

  get(c: Pick<Candidate, "provider" | "model">): ModelRecord {
    return this.records.get(keyOf(c)) ?? fresh();
  }

  success(c: Pick<Candidate, "provider" | "model">, ms: number): void {
    const r = this.get(c);
    this.records.set(keyOf(c), {
      ...r,
      ok: r.ok * 0.7 + 0.3,
      ms: r.ms === null ? ms : r.ms * 0.7 + ms * 0.3,
      restUntil: 0,
      lastFailure: undefined,
      answers: r.answers + 1,
    });
  }

  failure(c: Pick<Candidate, "provider" | "model">, kind: FailureKind, now: number, retryAfterMs?: number): void {
    const r = this.get(c);
    const rest = kind === "rate" && retryAfterMs ? Math.min(Math.max(retryAfterMs, 15_000), 30 * 60_000) : REST_MS[kind];
    this.records.set(keyOf(c), { ...r, ok: r.ok * 0.7, restUntil: now + rest, lastFailure: kind, failures: r.failures + 1 });
  }

  resting(c: Pick<Candidate, "provider" | "model">, now: number): boolean {
    return this.get(c).restUntil > now;
  }
}

/* ------------------------------------------------------------- ranking */

/** 0-10: faster is higher. Measured when known; otherwise guessed from the model's size. */
function speedOf(c: Candidate, rec: ModelRecord): number {
  if (rec.ms !== null) return Math.max(0, Math.min(10, 10 - rec.ms / 2500));
  return Math.max(0, Math.min(10, 11 - c.strength));
}

const WEIGHTS: Record<Scenario, { strength: number; speed: number }> = {
  quick: { strength: 0.45, speed: 0.55 },
  deep: { strength: 0.85, speed: 0.15 },
  vision: { strength: 0.75, speed: 0.25 },
};

export interface Ranked extends Candidate {
  score: number;
  resting: boolean;
  record: ModelRecord;
}

/** Failures that won't clear in seconds: a model resting for one of these is skipped, not retried last. */
export const SKIP_WHILE_RESTING: ReadonlySet<FailureKind> = new Set<FailureKind>(["auth", "not_free", "quota", "too_large", "unsupported"]);

/**
 * Candidates that can answer this scenario, best first. Free models come before paid ones; a
 * model that is resting goes last, so it is tried only once everything else has failed.
 */
export function rank(candidates: Candidate[], scenario: Scenario, health: ModelHealth, now: number): Ranked[] {
  const w = WEIGHTS[scenario];
  return candidates
    .filter((c) => c.tools && (scenario !== "vision" || c.vision))
    .map((c) => {
      const record = health.get(c);
      const score = (w.strength * c.strength + w.speed * speedOf(c, record)) * (0.4 + 0.6 * record.ok);
      return { ...c, score, resting: record.restUntil > now, record };
    })
    .sort((a, b) => Number(a.resting) - Number(b.resting) || Number(b.free) - Number(a.free) || b.score - a.score);
}

/* ------------------------------------------------------------- errors */

/** Sorts a provider's error into a failure kind, from its HTTP status and message. */
export function classify(status: number | undefined, message: string): FailureKind {
  const m = message.toLowerCase();
  if (status === 401 || status === 403 || /api key|unauthor|permission denied|invalid.*key|credentials/.test(m)) return "auth";
  // Groq answers 413 when a request is over the free per-minute token budget; that's about size, not money.
  if (status === 413 || /request too large|reduce your message size|context.?length|too many tokens/.test(m)) return "too_large";
  if (status === 429 || /resource.?exhausted|rate.?limit|quota/.test(m)) {
    // "limit: 0" means this model has no free tier at all. "Exceeded your current quota" (which also
    // mentions billing) means the free allowance is spent for now, usually until the day resets.
    if (/limit:\s*0\b|free.?tier.*(not|unavailable)|not available on the free tier/.test(m)) return "not_free";
    if (/exceeded your current quota|quota exceeded|per.?day|daily/.test(m)) return "quota";
    return "rate";
  }
  if (status === 404) return "unsupported";
  if (status === 400 && /tool|function|image|modalit|not support/.test(m)) return "unsupported";
  if (status === undefined || status >= 500 || /timeout|timed out|abort|overload|unavailable|fetch failed/.test(m)) return "busy";
  return "other";
}

/* ------------------------------------------------------------- NVIDIA */

// NVIDIA's list mixes chat models with embedders, rerankers, guards, speech and image models, and
// doesn't say which chat models take tools. Keep chat-shaped names; a model that refuses tools is
// marked "unsupported" by the router on its first try and rested.
const NVIDIA_SKIP =
  /(embed|rerank|retriever|guard|safety|reward|nemoguard|parse|ocr|clip|cosmos|whisper|asr|tts|riva|fastpitch|flux|sdxl|stable-diffusion|vista|paligemma|kosmos|deplot|fuyu|neva|nvclip|bge|e5-|arctic-embed|starcoder|codegemma|code-?llama|granite-.*-code|usdcode|-base\b|\bbase$|gemma-2b|-1b\b|-3b\b|tiny|mini-?4k)/i;
const NVIDIA_CHAT = /(instruct|chat|-it\b|gpt-oss|deepseek|qwen|kimi|nemotron|llama-4|mistral|mixtral|glm|minimax|phi-4|maverick|scout)/i;

/** Chat models from NVIDIA's list: not embedders, guards, speech, image or code-only models. */
export const nvidiaChatModels = (ids: string[]) => ids.filter((id) => NVIDIA_CHAT.test(id) && !NVIDIA_SKIP.test(id));
