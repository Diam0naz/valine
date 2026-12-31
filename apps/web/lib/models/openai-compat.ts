import "server-only";
import { SYSTEM_PROMPT, TOOLS, runTool, type ChatImage, type ChatTurn, type ToolContext } from "../tools";

// The chat's tool loop for providers that speak the OpenAI chat format (OpenRouter, Groq).

export interface CompatProvider {
  baseUrl: string;
  keyEnv: string;
}

export const COMPAT: Record<"openrouter" | "groq", CompatProvider> = {
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY" },
};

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

const tools = TOOLS.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));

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
  const messages: Msg[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...turns.map((t, i): Msg =>
      images.length && i === turns.length - 1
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
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(Math.min(40_000, left)),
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
