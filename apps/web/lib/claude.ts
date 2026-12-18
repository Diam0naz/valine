import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT, TOOLS, runTool, type ChatImage, type ChatTurn, type ToolContext } from "./tools";

export const CLAUDE_MODEL = "claude-opus-5-5";

/** Tool rounds per message, same as Gemini. */
const MAX_ROUNDS = 4;

let client: Anthropic | undefined;
function anthropic(): Anthropic {
  // Resolves ANTHROPIC_API_KEY (or an `ant auth login` profile) from the environment.
  client ??= new Anthropic();
  return client;
}

const tools: Anthropic.Beta.BetaTool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.parameters as Anthropic.Beta.BetaTool.InputSchema,
}));

/**
 * Answers with Claude through a manual tool loop (as in liqline's llm.ts), so both
 * providers share one tool list. Throws the SDK's errors (CredentialsError, APIError, ...).
 */
export async function runClaude(
  turns: ChatTurn[],
  images: ChatImage[],
  ctx: ToolContext,
): Promise<{ reply: string; model: string }> {
  const messages: Anthropic.Beta.BetaMessageParam[] = turns.map((t, i) =>
    images.length && i === turns.length - 1
      ? {
          role: "user",
          content: [
            ...images.map((im) => ({ type: "image" as const, source: { type: "base64" as const, media_type: im.mimeType, data: im.data } })),
            { type: "text" as const, text: t.content },
          ],
        }
      : { role: t.role, content: t.content },
  );

  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const res = await anthropic().beta.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: 16000,
      output_config: { effort: "low" },
      // On a safety decline, the API retries on a fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      // On the last round, offer no tools so the model has to answer in text.
      ...(round < MAX_ROUNDS && { tools }),
      messages,
    });
    messages.push({ role: "assistant", content: res.content }); // unchanged, thinking blocks included

    if (res.stop_reason === "refusal") return { reply: "Sorry, I can't help with that one.", model: res.model };
    if (res.stop_reason === "pause_turn") continue;
    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason === "tool_use" && uses.length) {
      const results = await Promise.all(
        uses.map(async (u): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          const r = await runTool(u.name, (u.input ?? {}) as Record<string, unknown>, ctx);
          return {
            type: "tool_result",
            tool_use_id: u.id,
            content: JSON.stringify(r.ok ? r.output : { error: r.error }),
            ...(!r.ok && { is_error: true }),
          };
        }),
      );
      messages.push({ role: "user", content: results }); // every result in one message
      continue;
    }
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    const cut = res.stop_reason === "max_tokens" ? "\n\n(Answer cut off at the length limit.)" : "";
    return { reply: (text || "(no answer)") + cut, model: res.model };
  }
  throw new Error(`Claude did not finish within ${MAX_ROUNDS} tool rounds`);
}
