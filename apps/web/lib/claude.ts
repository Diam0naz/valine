import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { SYSTEM_PROMPT, getSolPriceTool, type ChatTurn } from "./tools";

export const CLAUDE_MODEL = "claude-opus-5-5";

const solPriceTool = betaTool({
  name: getSolPriceTool.name,
  description: getSolPriceTool.description,
  inputSchema: getSolPriceTool.parameters,
  run: async () => JSON.stringify(await getSolPriceTool.run({})),
});

let client: Anthropic | undefined;
function anthropic(): Anthropic {
  // Resolves ANTHROPIC_API_KEY (or an `ant auth login` profile) from the environment.
  client ??= new Anthropic();
  return client;
}

/** Answers with Claude. Throws the SDK's errors (CredentialsError, APIError, ...) to the caller. */
export async function runClaude(turns: ChatTurn[]): Promise<{ reply: string; model: string }> {
  const final = await anthropic().beta.messages.toolRunner({
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    max_iterations: 4,
    output_config: { effort: "low" },
    // On a safety decline, the API retries on a fallback model inside the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    tools: [solPriceTool],
    messages: turns,
  });

  if (final.stop_reason === "refusal") {
    return { reply: "Sorry, I can't help with that one.", model: final.model };
  }
  const reply = final.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return { reply: reply || "(no answer)", model: final.model };
}
