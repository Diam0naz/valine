import { ChatError, chat } from "@/lib/chat";
import type { ChatTurn } from "@/lib/tools";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
    const { reply, provider, model } = await chat(turns);
    return Response.json({ reply, provider, model });
  } catch (err) {
    if (err instanceof ChatError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    console.error(err);
    return Response.json({ error: "Chat failed" }, { status: 500 });
  }
}
