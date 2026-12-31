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
import { ProviderError } from "./models/openai-compat";

// Same tool loop as liqline's frontend/lib/agent/llm.ts. Which Gemini model answers, and what to
// try when it fails, is the router's job (lib/models/catalog, lib/chat.ts): this runs one model.

/** One call may take this long before the model counts as hung. */
const CALL_TIMEOUT_MS = 30_000;

/** Tool rounds per message. */
const MAX_ROUNDS = 4;

let client: GoogleGenAI | undefined;
function gemini(): GoogleGenAI {
  client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

async function generate(ai: GoogleGenAI, req: Omit<GenerateContentParameters, "model">, model: string, deadline: number): Promise<GenerateContentResponse> {
  const left = deadline - Date.now();
  if (left < 1_500) throw new ProviderError(`${model} ran out of time`);
  try {
    return await ai.models.generateContent({ ...req, model, config: { ...req.config, abortSignal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)) } });
  } catch (e) {
    if (e instanceof ApiError) {
      // A 429 says how long to wait, as retryDelay "37s".
      const wait = /retry(?:Delay)?\W*(\d+(?:\.\d+)?)s/i.exec(e.message);
      throw new ProviderError(`${model}: HTTP ${e.status} ${e.message}`.slice(0, 800), e.status, wait ? Number(wait[1]) * 1000 : undefined);
    }
    throw new ProviderError(`${model}: ${e instanceof Error ? `${e.name} ${e.message}` : String(e)}`);
  }
}

const declarations: FunctionDeclaration[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  parametersJsonSchema: t.parameters,
}));

/** Answers with one Gemini model. Throws ProviderError on API errors and on blocked or empty replies. */
export async function runGemini(
  model: string,
  turns: ChatTurn[],
  images: ChatImage[],
  ctx: ToolContext,
  deadline: number,
): Promise<{ reply: string; model: string }> {
  const ai = gemini();
  const contents: Content[] = turns.map((t, i) => ({
    role: t.role === "assistant" ? "model" : "user",
    parts:
      images.length && i === turns.length - 1
        ? [...images.map((im) => ({ inlineData: { mimeType: im.mimeType, data: im.data } })), { text: t.content }]
        : [{ text: t.content }],
  }));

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
      model,
      deadline,
    );
    const content = res.candidates?.[0]?.content;
    if (!content?.parts?.length) {
      const why = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "no content";
      throw new ProviderError(`${model} returned no answer: ${why}`, why === "SAFETY" || why === "PROHIBITED_CONTENT" ? 400 : undefined);
    }
    contents.push(content); // as returned: keeps thought signatures for the next request

    const calls = res.functionCalls ?? [];
    if (!calls.length) {
      const reply = res.text?.trim();
      if (!reply) {
        throw new ProviderError(`${model} returned an empty reply: ${res.candidates?.[0]?.finishReason ?? "unknown"}`);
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
  throw new ProviderError(`${model} did not finish within ${MAX_ROUNDS} tool rounds`);
}

const toResponse = (r: Awaited<ReturnType<typeof runTool>>): Record<string, unknown> =>
  r.ok ? { output: r.output } : { error: r.error };
