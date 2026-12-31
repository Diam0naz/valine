import { ChatError, FRIENDLY, chat } from "@/lib/chat";
import { parseLabDigest } from "@/lib/lab/log";
import { parseJournalDigest, parseTradeContext } from "@/lib/orders";
import { parseTerminalView } from "@/lib/terminal/model";
import type { ChatImage, ChatTurn } from "@/lib/tools";

export const dynamic = "force-dynamic";
// The router tries models in turn inside 105 s (lib/chat.ts).
export const maxDuration = 120;

const MAX_TURNS = 40;
const MAX_CHARS = 4_000;
/** ~4 MB image as base64. */
const MAX_IMAGE_CHARS = 5_600_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const MAX_IMAGES = 4;

function parseOne(img: unknown): ChatImage | null {
  const { mimeType, data } = (img ?? {}) as Partial<ChatImage>;
  if (typeof mimeType !== "string" || !IMAGE_TYPES.has(mimeType)) return null;
  if (typeof data !== "string" || data.length === 0 || data.length > MAX_IMAGE_CHARS) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  return { mimeType: mimeType as ChatImage["mimeType"], data };
}

/** Images (chart screenshots, photos) for the newest message: up to four. `image` (one) is still accepted. null = invalid. */
function parseImages(body: unknown): ChatImage[] | null {
  const b = body as { images?: unknown; image?: unknown };
  const list = Array.isArray(b?.images) ? b.images : b?.image !== undefined && b?.image !== null ? [b.image] : [];
  if (list.length > MAX_IMAGES) return null;
  const out = list.map(parseOne);
  return out.every((x): x is ChatImage => x !== null) ? out : null;
}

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

/** Pulse's recent events as the browser summarised them: short lines, at most ten. */
/** Notes from the user's device memory that bear on this message: short lines, at most three. */
const parseMemory = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 3).map((s) => s.replace(/[\[\]]/g, "").slice(0, 220)) : [];

const parsePulse = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 10).map((s) => s.slice(0, 200)) : [];

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const turns = parseTurns(body);
  const images = parseImages(body);
  if (!turns || images === null) {
    return Response.json({ error: "That message couldn't be sent. Try a shorter message, or fewer or smaller pictures." }, { status: 400 });
  }

  try {
    const trade = parseTradeContext((body as { trade?: unknown }).trade);
    const journal = parseJournalDigest((body as { journal?: unknown }).journal);
    const terminal = parseTerminalView((body as { terminal?: unknown }).terminal);
    const pulse = parsePulse((body as { pulse?: unknown }).pulse);
    const lab = parseLabDigest((body as { lab?: unknown }).lab);
    const memory = parseMemory((body as { memory?: unknown }).memory);
    const { reply, provider, model, free, scenario, focus, orders, watches, actions, plans, overlays, labRuns, labRules, notes, pictures } = await chat(turns, trade, images, journal, terminal, pulse, lab, memory);
    return Response.json({ reply, provider, model, free, scenario, focus, orders, watches, actions, plans, overlays, labRuns, labRules, notes, pictures });
  } catch (err) {
    if (err instanceof ChatError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    console.error(err);
    return Response.json({ error: FRIENDLY.failed }, { status: 500 });
  }
}
