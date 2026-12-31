import "server-only";
import { nvidiaChatModels, strengthOf, type Candidate, type ProviderId } from "./catalog";

// Live model lists, from each provider that has a key on the server. Refreshed every 15 minutes;
// when a list can't be read, a short built-in list stands in so the chat still answers.
//
// Free only: Gemini's Flash models (Pro has no free tier), OpenRouter models priced at zero, Groq's
// models (free on a free-tier key) and NVIDIA's hosted models (free tier, 40 requests a minute).
// Claude is the paid fallback, last in line.

const LIST_TTL_MS = 15 * 60_000;
const FAILED_LIST_TTL_MS = 2 * 60_000;
const LIST_TIMEOUT_MS = 6_000;
/** Models per provider worth trying in one message. */
const PER_PROVIDER = 8;

export const PROVIDER_KEYS: Record<ProviderId, string> = {
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  claude: "ANTHROPIC_API_KEY",
};

export const isSetUp = (p: ProviderId) => !!process.env[PROVIDER_KEYS[p]];

const cache = new Map<ProviderId, { at: number; ttl: number; list: Candidate[]; live: boolean }>();

async function getJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(LIST_TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/* ------------------------------------------------------------- Gemini */

const GEMINI_SKIP = /(live|tts|image|embed|audio|native|customtools|robotics|computer-use|learnlm|aqa|veo|imagen|gemma)/;

function geminiCandidate(model: string): Candidate {
  return { provider: "gemini", model, free: true, vision: true, tools: true, strength: strengthOf(model) };
}

/** Models the user pinned with GEMINI_MODEL and GEMINI_FALLBACK_MODELS, if any. */
function geminiPinned(): string[] {
  return [process.env.GEMINI_MODEL ?? "", ...(process.env.GEMINI_FALLBACK_MODELS ?? "").split(",")].map((m) => m.trim()).filter(Boolean);
}

const GEMINI_DEFAULTS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];

async function geminiList(): Promise<Candidate[]> {
  const out: string[] = [];
  let page: string | undefined;
  for (let i = 0; i < 4; i++) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`;
    const j = (await getJson(url, { "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" })) as { models?: unknown; nextPageToken?: string };
    for (const m of arr(j.models)) {
      const id = String(m.name ?? "").replace(/^models\//, "");
      if (!/^gemini-\d/.test(id) || GEMINI_SKIP.test(id)) continue;
      if (!strs(m.supportedGenerationMethods).includes("generateContent")) continue;
      // Pro models have no free tier; they cost money on a key with billing.
      if (/-pro\b|-pro-/.test(id) && process.env.GEMINI_ALLOW_PAID !== "1") continue;
      out.push(id);
    }
    page = j.nextPageToken;
    if (!page) break;
  }
  // Newest of each name only: drop dated snapshots ("-001", "-09-2026") when the plain name is listed.
  const names = new Set(out);
  const base = (id: string) => id.replace(/-(\d{3}|\d{2}-\d{4}|preview-\d{2}-\d{2})$/, "");
  const plain = out.filter((id) => base(id) === id || !names.has(base(id)));
  return [...new Set([...geminiPinned(), ...plain])].map(geminiCandidate);
}

/* ---------------------------------------------------------- OpenRouter */

async function openrouterList(): Promise<Candidate[]> {
  const j = (await getJson("https://openrouter.ai/api/v1/models?supported_parameters=tools", {
    Authorization: `Bearer ${process.env.OPENROUTER_API_KEY ?? ""}`,
  })) as { data?: unknown };
  const now = Date.now() / 1000;
  return arr(j.data)
    .filter((m) => {
      const p = (m.pricing ?? {}) as Record<string, unknown>;
      const zero = (v: unknown) => v === undefined || v === null || Number(v) === 0;
      const id = String(m.id ?? "");
      const expires = typeof m.expiration_date === "string" ? Date.parse(m.expiration_date) / 1000 : NaN;
      return (
        id &&
        !id.startsWith("openrouter/") &&
        zero(p.prompt) &&
        zero(p.completion) &&
        zero(p.request) &&
        strs(m.supported_parameters).includes("tools") &&
        !(expires < now)
      );
    })
    .map((m) => {
      const id = String(m.id);
      const arch = (m.architecture ?? {}) as Record<string, unknown>;
      return {
        provider: "openrouter" as const,
        model: id,
        free: true,
        vision: strs(arch.input_modalities).includes("image"),
        tools: true,
        strength: strengthOf(id),
      };
    });
}

/* ---------------------------------------------------------------- Groq */

const GROQ_SKIP = /(whisper|orpheus|guard|tts|playai|distil|compound|allam)/;

async function groqList(): Promise<Candidate[]> {
  const j = (await getJson("https://api.groq.com/openai/v1/models", { Authorization: `Bearer ${process.env.GROQ_API_KEY ?? ""}` })) as {
    data?: unknown;
  };
  return arr(j.data)
    .filter((m) => m.active !== false && typeof m.id === "string" && !GROQ_SKIP.test(m.id as string))
    .map((m) => {
      const id = String(m.id);
      return {
        provider: "groq" as const,
        model: id,
        free: true,
        vision: /vision|llama-4|scout|maverick/.test(id),
        tools: true,
        strength: strengthOf(id),
      };
    });
}

const GROQ_DEFAULTS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];

/* -------------------------------------------------------------- NVIDIA */

export function nvidiaCandidate(id: string) {
  return {
    provider: "nvidia" as const,
    model: id,
    free: true,
    vision: /(vision|-vl\b|vl-|maverick|scout|llama-4|multimodal|omni)/i.test(id),
    tools: true,
    strength: strengthOf(id),
  };
}

async function nvidiaList(): Promise<Candidate[]> {
  const j = (await getJson("https://integrate.api.nvidia.com/v1/models", { Authorization: `Bearer ${process.env.NVIDIA_API_KEY ?? ""}` })) as {
    data?: unknown;
  };
  return nvidiaChatModels(arr(j.data).map((m) => String(m.id ?? "")).filter(Boolean)).map(nvidiaCandidate);
}

const NVIDIA_DEFAULTS = ["meta/llama-3.3-70b-instruct", "openai/gpt-oss-120b", "qwen/qwen3-235b-a22b", "deepseek-ai/deepseek-v3.1"];

/* --------------------------------------------------------------- all */

const SOURCES: Record<Exclude<ProviderId, "claude">, { list: () => Promise<Candidate[]>; fallback: () => Candidate[] }> = {
  gemini: { list: geminiList, fallback: () => [...new Set([...geminiPinned(), ...GEMINI_DEFAULTS])].map(geminiCandidate) },
  openrouter: { list: openrouterList, fallback: () => [] },
  groq: {
    list: groqList,
    fallback: () => GROQ_DEFAULTS.map((model) => ({ provider: "groq" as const, model, free: true, vision: false, tools: true, strength: strengthOf(model) })),
  },
  nvidia: { list: nvidiaList, fallback: () => NVIDIA_DEFAULTS.map(nvidiaCandidate) },
};

const CLAUDE: Candidate = { provider: "claude", model: "claude-opus-5-5", free: false, vision: true, tools: true, strength: 9.5 };

export interface SourceStatus {
  provider: ProviderId;
  setUp: boolean;
  /** true when the list came from the provider just now, false when the built-in list stands in */
  live: boolean;
  models: number;
}

/** Every model the server can use right now, from every provider with a key. */
export async function candidates(): Promise<{ list: Candidate[]; sources: SourceStatus[] }> {
  const now = Date.now();
  const providers = (Object.keys(SOURCES) as (keyof typeof SOURCES)[]).filter(isSetUp);
  const lists = await Promise.all(
    providers.map(async (p) => {
      const hit = cache.get(p);
      if (hit && now - hit.at < hit.ttl) return { p, ...hit };
      try {
        const list = (await SOURCES[p].list()).sort((a, b) => b.strength - a.strength).slice(0, PER_PROVIDER);
        const entry = { at: now, ttl: LIST_TTL_MS, list: list.length ? list : SOURCES[p].fallback(), live: list.length > 0 };
        cache.set(p, entry);
        return { p, ...entry };
      } catch (err) {
        console.warn(`[models] couldn't list ${p} models, using the built-in list:`, err instanceof Error ? err.message : err);
        const entry = { at: now, ttl: FAILED_LIST_TTL_MS, list: SOURCES[p].fallback(), live: false };
        cache.set(p, entry);
        return { p, ...entry };
      }
    }),
  );
  const list = lists.flatMap((l) => l.list);
  if (isSetUp("claude")) list.push(CLAUDE);
  const sources: SourceStatus[] = (["gemini", "openrouter", "groq", "nvidia", "claude"] as ProviderId[]).map((p) => {
    const l = lists.find((x) => x.p === p);
    return { provider: p, setUp: isSetUp(p), live: p === "claude" ? isSetUp(p) : !!l?.live, models: p === "claude" ? (isSetUp(p) ? 1 : 0) : (l?.list.length ?? 0) };
  });
  return { list, sources };
}
