import "server-only";
import { SYSTEM_PROMPT, TOOLS, runTool, type ChatImage, type ChatTurn, type ToolContext } from "../tools";
import { leanPrompt, pickTools, trimTurns } from "./lean";

// The chat's tool loop for providers that speak the OpenAI chat format (OpenRouter, Groq).

export interface CompatProvider {
  baseUrl: string;
  keyEnv: string;
  /** Room left for the reply. Groq counts it against the per-minute token budget, so keep it modest. */
  maxTokens: number;
  /** Send the slim request (lib/models/lean) instead of the full one. */
  lean: boolean;
}

// OpenRouter and Groq get the slim request (lib/models/lean): their free tiers allow a few thousand
// tokens a minute, and the full request is about 8,500. NVIDIA's free tier counts requests (40 a
// minute), not tokens, so it gets the full request.
export const COMPAT: Record<"openrouter" | "groq" | "nvidia", CompatProvider> = {
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", maxTokens: 1500, lean: true },
  groq: { baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", maxTokens: 1200, lean: true },
  nvidia: { baseUrl: "https://integrate.api.nvidia.com/v1", keyEnv: "NVIDIA_API_KEY", maxTokens: 4096, lean: false },
};

/** One call may take this long before the model counts as hung. */
const CALL_TIMEOUT_MS = 25_000;

/** A provider's error, with what's needed to sort it (lib/models/catalog classify). */
export class ProviderError extends Error {
  readonly status?: number;
  readonly retryAfterMs?: number;
  constructor(message: string, status?: number, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const MAX_ROUNDS = 4;

const asTool = (t: (typeof TOOLS)[number]) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } });

type Msg =
  | { role: "system" | "user" | "assistant"; content: unknown; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

function parseArgs(s: string | undefined): Record<string, unknown> {
  try {
    const v = JSON.parse(s || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content))
    return content
      .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text ?? "") : ""))
      .join("")
      .trim();
  return "";
}

/** Answers with one model of an OpenAI-format provider. Throws ProviderError on API errors and empty replies. */
export async function runCompat(
  provider: CompatProvider,
  model: string,
  turns: ChatTurn[],
  images: ChatImage[],
  ctx: ToolContext,
  deadline: number,
): Promise<{ reply: string; model: string }> {
  const text = turns[turns.length - 1]?.content ?? "";
  const names = provider.lean ? pickTools(text) : TOOLS.map((t) => t.name);
  const tools = TOOLS.filter((t) => names.includes(t.name)).map(asTool);
  const messages: Msg[] = [
    { role: "system", content: provider.lean ? leanPrompt(SYSTEM_PROMPT, names, { images: images.length > 0, text }) : SYSTEM_PROMPT },
    ...(provider.lean ? trimTurns(turns) : turns).map((t, i, kept): Msg =>
      images.length && i === kept.length - 1
        ? {
            role: "user",
            content: [
              { type: "text", text: t.content },
              ...images.map((im) => ({ type: "image_url", image_url: { url: `data:${im.mimeType};base64,${im.data}` } })),
            ],
          }
        : { role: t.role, content: t.content },
    ),
  ];

  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const left = deadline - Date.now();
    if (left < 1_500) throw new ProviderError(`${model} ran out of time`);
    let res: Response;
    try {
      res = await fetch(`${provider.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env[provider.keyEnv] ?? ""}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          // On the last round, offer no tools so the model has to answer in text.
          ...(round < MAX_ROUNDS && { tools, tool_choice: "auto" }),
          max_tokens: provider.maxTokens,
        }),
        signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)),
      });
    } catch (e) {
      throw new ProviderError(`${model}: ${e instanceof Error ? `${e.name} ${e.message}` : String(e)}`);
    }
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).slice(0, 600);
      const after = Number(res.headers.get("retry-after"));
      throw new ProviderError(`${model}: HTTP ${res.status} ${body}`, res.status, Number.isFinite(after) && after > 0 ? after * 1000 : undefined);
    }
    const j = (await res.json().catch(() => null)) as { choices?: { message?: Msg & { tool_calls?: ToolCall[] } }[]; error?: { message?: string; code?: number } } | null;
    // OpenRouter can send an error inside a 200.
    if (j?.error) throw new ProviderError(`${model}: ${j.error.message ?? "error"}`, typeof j.error.code === "number" ? j.error.code : undefined);
    const msg = j?.choices?.[0]?.message;
    if (!msg) throw new ProviderError(`${model} returned no message`);
    const calls = (msg.role === "assistant" && msg.tool_calls) || [];
    messages.push({ role: "assistant", content: msg.role === "tool" ? "" : (msg.content ?? ""), ...(calls.length && { tool_calls: calls }) });
    if (!calls.length) {
      const reply = textOf(msg.role === "tool" ? "" : msg.content);
      if (!reply) throw new ProviderError(`${model} returned an empty reply`);
      return { reply, model };
    }
    const results = await Promise.all(
      calls.map(async (c): Promise<Msg> => {
        const r = await runTool(c.function?.name ?? "", parseArgs(c.function?.arguments), ctx);
        return { role: "tool", tool_call_id: c.id, content: JSON.stringify(r.ok ? r.output : { error: r.error }) };
      }),
    );
    messages.push(...results);
  }
  throw new ProviderError(`${model} did not finish within ${MAX_ROUNDS} tool rounds`);
}
