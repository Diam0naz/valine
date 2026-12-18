import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";

// Pulse's voice: a fast, cheap model that turns a burst of chart signals into one or two lines the
// trader can act on, and a priority. Speed over depth: the slow model (the chat) does the thinking
// when the user asks. Gemini flash-lite first, Claude Haiku when Gemini is down or unset.

const GEMINI_MODEL = process.env.PULSE_GEMINI_MODEL || process.env.JEV_GEMINI_MODEL || "gemini-3.5-flash-lite";
const CLAUDE_MODEL = process.env.PULSE_CLAUDE_MODEL || process.env.JEV_CLAUDE_MODEL || "claude-haiku-5-5";
const TIMEOUT_MS = 8_000;

export type Priority = "low" | "watch" | "act";
export interface Take {
  take: string;
  priority: Priority;
  model: string;
}

export interface NarrateInput {
  /** One line per recent signal, newest first. */
  events: string[];
  /** One-line description of what is on screen. */
  terminal?: string;
  /** Armed plans, one line each. */
  plans?: string[];
}

const SYSTEM = `You are Pulse, the fast reflex layer of a Solana trading terminal. You watch every chart on
screen and speak only when something matters. You get the latest detector signals (line crosses, zone
entries, volume spikes, RSI extremes, breakouts, impulse candles) and the trader's armed plans.

Reply with JSON: "take" is at most two short sentences: what just happened, and what to watch or do
next (e.g. "retest of your 182 level is the entry your plan wants"). Mention a drawing's author when it
matters ("your trendline", "the agent's zone"). "priority" is "act" only when an armed plan fired or a
level the trader drew was decisively broken, "watch" for things worth a glance, "low" otherwise.
Never tell the trader a trade was placed: they sign every trade. No hype, no advice disclaimers.`;

const SCHEMA = {
  type: "object",
  properties: {
    take: { type: "string" },
    priority: { type: "string", enum: ["low", "watch", "act"] },
  },
  required: ["take", "priority"],
  additionalProperties: false,
};

function prompt(input: NarrateInput): string {
  return [
    input.terminal ? `On screen: ${input.terminal}` : "",
    input.plans?.length ? `Armed plans:\n${input.plans.map((p) => `- ${p}`).join("\n")}` : "Armed plans: none",
    `Signals (newest first):\n${input.events.map((e) => `- ${e}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function parse(raw: string | undefined, model: string): Take {
  const v = JSON.parse(raw ?? "") as { take?: unknown; priority?: unknown };
  const take = typeof v.take === "string" ? v.take.trim().slice(0, 400) : "";
  const priority: Priority = v.priority === "act" || v.priority === "watch" ? v.priority : "low";
  if (!take) throw new Error(`${model} returned no take`);
  return { take, priority, model };
}

let gemini: GoogleGenAI | undefined;
async function viaGemini(input: NarrateInput): Promise<Take> {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
  gemini ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const res = await gemini.models.generateContent({
    model: GEMINI_MODEL,
    contents: [{ role: "user", parts: [{ text: prompt(input) }] }],
    config: {
      systemInstruction: SYSTEM,
      responseMimeType: "application/json",
      responseJsonSchema: SCHEMA,
      maxOutputTokens: 300,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    },
  });
  return parse(res.text, GEMINI_MODEL);
}

let claude: Anthropic | undefined;
async function viaClaude(input: NarrateInput): Promise<Take> {
  // Resolves ANTHROPIC_API_KEY (or an `ant auth login` profile) from the environment.
  claude ??= new Anthropic({ maxRetries: 1 });
  const res = await claude.messages.create(
    {
      model: CLAUDE_MODEL,
      max_tokens: 1024,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: "user", content: prompt(input) }],
    },
    { timeout: TIMEOUT_MS },
  );
  if (res.stop_reason === "refusal") throw new Error(`${CLAUDE_MODEL} declined`);
  const text = res.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text;
  return parse(text, res.model);
}

/** One take on the latest signals. Throws when every model fails. */
export async function narrate(input: NarrateInput): Promise<Take> {
  try {
    return await viaGemini(input);
  } catch (e) {
    console.warn(`[pulse] gemini failed: ${e instanceof Error ? e.message : String(e)}`);
    return await viaClaude(input);
  }
}
