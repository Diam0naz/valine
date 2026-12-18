import "server-only";
import {
  ApiError,
  GoogleGenAI,
  type Content,
  type FunctionDeclaration,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type Part,
} from "@google/genai";
import { SYSTEM_PROMPT, TOOLS, runTool, type ChatImage, type ChatTurn, type ToolContext } from "./tools";

// Same approach as liqline's frontend/lib/agent/llm.ts.

/** Gemini models to try in order when one is overloaded (503) or rate-limited (429). */
const GEMINI_CHAIN = [
  process.env.GEMINI_MODEL || "gemini-3.8-flash",
  ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.6-flash,gemini-3.5-flash-lite")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
].filter((m, i, all) => all.indexOf(m) === i);

/** Models that just failed (overload, quota or a hang) are skipped for five minutes. liqline uses one
 * minute; here a free-tier quota 429 or a hang repeated on nearly every message, costing ~30 s each. */
const coolingUntil = new Map<string, number>();
const COOL_MS = 5 * 60_000;
const RETRIES = 2;
const transient = (e: unknown) => e instanceof ApiError && [429, 500, 503, 504].includes(e.status);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Beyond liqline: a model that hangs (seen here for over 3 minutes) is cut off and
// skipped like an overloaded one, and the whole Gemini turn has a time budget, so the
// Claude fallback still has time to answer inside the route's maxDuration.
const CALL_TIMEOUT_MS = 30_000;
const TURN_BUDGET_MS = 70_000;
const stalled = (e: unknown) =>
  e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError" || /fetch failed/i.test(e.message));

/** Tool rounds per message. */
const MAX_ROUNDS = 4;

let client: GoogleGenAI | undefined;
function gemini(): GoogleGenAI {
  client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

async function generate(
  ai: GoogleGenAI,
  req: Omit<GenerateContentParameters, "model">,
  pinned: { model: string | null },
  deadline: number,
): Promise<GenerateContentResponse> {
  const now = Date.now();
  const fresh = GEMINI_CHAIN.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
  // Within one turn, stay on the model that answered: thought signatures belong to it.
  const chain = pinned.model ? [pinned.model] : fresh.length ? fresh : GEMINI_CHAIN;
  let last: unknown;
  for (const model of chain) {
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      const left = deadline - Date.now();
      if (left < 1_000) throw new Error(`Gemini ran out of its ${TURN_BUDGET_MS / 1000}s budget`, { cause: last });
      const started = Date.now();
      try {
        const res = await ai.models.generateContent({
          ...req,
          model,
          config: { ...req.config, abortSignal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)) },
        });
        pinned.model = model;
        return res;
      } catch (e) {
        last = e;
        const why = e instanceof ApiError ? `HTTP ${e.status}` : e instanceof Error ? e.name : String(e);
        console.warn(`[gemini] ${model} attempt ${attempt + 1} failed after ${Date.now() - started}ms: ${why}`);
        if (stalled(e)) break; // don't wait on a hung model twice: cool it and try the next
        if (!transient(e)) throw e;
        await sleep(800 * (attempt + 1));
      }
    }
    coolingUntil.set(model, Date.now() + COOL_MS);
  }
  throw last;
}

const declarations: FunctionDeclaration[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  parametersJsonSchema: t.parameters,
}));

/** Answers with Gemini. Throws on API errors and on blocked or empty replies. */
export async function runGemini(
  turns: ChatTurn[],
  images: ChatImage[],
  ctx: ToolContext,
): Promise<{ reply: string; model: string }> {
  const ai = gemini();
  const contents: Content[] = turns.map((t, i) => ({
    role: t.role === "assistant" ? "model" : "user",
    parts:
      images.length && i === turns.length - 1
        ? [...images.map((im) => ({ inlineData: { mimeType: im.mimeType, data: im.data } })), { text: t.content }]
        : [{ text: t.content }],
  }));
  const pinned: { model: string | null } = { model: null };
  const deadline = Date.now() + TURN_BUDGET_MS;

  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const res = await generate(
      ai,
      {
        contents,
        config: {
          systemInstruction: SYSTEM_PROMPT,
          // On the last round, offer no tools so the model has to answer in text.
          ...(round < MAX_ROUNDS && { tools: [{ functionDeclarations: declarations }] }),
        },
      },
      pinned,
      deadline,
    );
    const model = pinned.model!;
    const content = res.candidates?.[0]?.content;
    if (!content?.parts?.length) {
      const why = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "no content";
      throw new Error(`Gemini (${model}) returned no answer: ${why}`);
    }
    contents.push(content); // as returned: keeps thought signatures for the next request

    const calls = res.functionCalls ?? [];
    if (!calls.length) {
      const reply = res.text?.trim();
      if (!reply) {
        throw new Error(`Gemini (${model}) returned an empty reply: ${res.candidates?.[0]?.finishReason ?? "unknown"}`);
      }
      return { reply, model };
    }
    const results: Part[] = await Promise.all(
      calls.map(async (c) => ({
        functionResponse: { id: c.id, name: c.name, response: toResponse(await runTool(c.name ?? "", c.args ?? {}, ctx)) },
      })),
    );
    contents.push({ role: "user", parts: results });
  }
  throw new Error(`Gemini did not finish within ${MAX_ROUNDS} tool rounds`);
}

const toResponse = (r: Awaited<ReturnType<typeof runTool>>): Record<string, unknown> =>
  r.ok ? { output: r.output } : { error: r.error };
