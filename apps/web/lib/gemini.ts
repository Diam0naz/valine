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
import { SYSTEM_PROMPT, getSolPriceTool, type ChatTurn } from "./tools";

// Same approach as liqline's frontend/lib/agent/llm.ts.

/** Gemini models to try in order when one is overloaded (503) or rate-limited (429). */
const GEMINI_CHAIN = [
  process.env.GEMINI_MODEL || "gemini-3.8-flash",
  ...(process.env.GEMINI_FALLBACK_MODELS ?? "gemini-3.6-flash,gemini-3.5-flash-lite")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean),
].filter((m, i, all) => all.indexOf(m) === i);

/** Models that just reported overload are skipped for a minute. */
const coolingUntil = new Map<string, number>();
const COOL_MS = 60_000;
const RETRIES = 2;
const transient = (e: unknown) => e instanceof ApiError && [429, 500, 503, 504].includes(e.status);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
): Promise<GenerateContentResponse> {
  const now = Date.now();
  const fresh = GEMINI_CHAIN.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
  // Within one turn, stay on the model that answered: thought signatures belong to it.
  const chain = pinned.model ? [pinned.model] : fresh.length ? fresh : GEMINI_CHAIN;
  let last: unknown;
  for (const model of chain) {
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      try {
        const res = await ai.models.generateContent({ ...req, model });
        pinned.model = model;
        return res;
      } catch (e) {
        last = e;
        if (!transient(e)) throw e;
        await sleep(800 * (attempt + 1));
      }
    }
    coolingUntil.set(model, Date.now() + COOL_MS);
  }
  throw last;
}

const tools = [getSolPriceTool];
const declarations: FunctionDeclaration[] = tools.map((t) => ({
  name: t.name,
  description: t.description,
  parametersJsonSchema: t.parameters,
}));

async function runTool(name: string | undefined): Promise<Record<string, unknown>> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { error: `Unknown tool: ${name}` };
  try {
    return { output: await tool.run({}) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Answers with Gemini. Throws on API errors and on blocked or empty replies. */
export async function runGemini(turns: ChatTurn[]): Promise<{ reply: string; model: string }> {
  const ai = gemini();
  const contents: Content[] = turns.map((t) => ({
    role: t.role === "assistant" ? "model" : "user",
    parts: [{ text: t.content }],
  }));
  const pinned: { model: string | null } = { model: null };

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
        functionResponse: { id: c.id, name: c.name, response: await runTool(c.name) },
      })),
    );
    contents.push({ role: "user", parts: results });
  }
  throw new Error(`Gemini did not finish within ${MAX_ROUNDS} tool rounds`);
}
