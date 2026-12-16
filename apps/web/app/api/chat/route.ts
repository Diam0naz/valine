import Anthropic from "@anthropic-ai/sdk";
import { MODEL, SYSTEM_PROMPT, anthropic, getSolPriceTool } from "@/lib/claude";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type ChatTurn = { role: "user" | "assistant"; content: string };

const MAX_TURNS = 40;
const MAX_CHARS = 4_000;

function parseTurns(body: unknown): ChatTurn[] | null {
  const messages = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_TURNS) {
    return null;
  }
  const turns: ChatTurn[] = [];
  for (const m of messages) {
    const role = (m as ChatTurn)?.role;
    const content = (m as ChatTurn)?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
    if (content.length === 0 || content.length > MAX_CHARS) return null;
    turns.push({ role, content });
  }
  if (turns[0].role !== "user" || turns[turns.length - 1].role !== "user") return null;
  return turns;
}

export async function POST(req: Request) {
  const turns = parseTurns(await req.json().catch(() => null));
  if (!turns) {
    return Response.json({ error: "Invalid chat payload" }, { status: 400 });
  }

  try {
    const final = await anthropic().beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 16000,
      max_iterations: 4,
      output_config: { effort: "low" },
      // On a safety decline, the API retries on a fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      tools: [getSolPriceTool],
      messages: turns,
    });

    if (final.stop_reason === "refusal") {
      return Response.json({ reply: "Sorry, I can't help with that one." });
    }
    const reply = final.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    return Response.json({ reply: reply || "(no answer)" });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      return Response.json(
        { error: "The server has no valid Anthropic credentials. Set ANTHROPIC_API_KEY." },
        { status: 500 },
      );
    }
    if (err instanceof Anthropic.RateLimitError) {
      return Response.json({ error: "Rate limited, try again shortly." }, { status: 429 });
    }
    if (err instanceof Anthropic.APIError) {
      return Response.json({ error: `Claude API error (${err.status})` }, { status: 502 });
    }
    console.error(err);
    return Response.json({ error: "Chat failed" }, { status: 500 });
  }
}
