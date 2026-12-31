import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelHealth, REST_MS, classify, nvidiaChatModels, rank, scenarioOf, strengthOf, type Candidate } from "./catalog.ts";

const c = (provider: Candidate["provider"], model: string, extra: Partial<Candidate> = {}): Candidate => ({
  provider,
  model,
  free: provider !== "claude",
  vision: provider === "gemini",
  tools: true,
  strength: strengthOf(model),
  ...extra,
});

test("messages are sorted into quick asks, analysis and pictures", () => {
  assert.equal(scenarioOf("price of SOL", 0), "quick");
  assert.equal(scenarioOf("show JUP on 4h", 0), "quick");
  assert.equal(scenarioOf("Analyze this setup and tell me where support is", 0), "deep");
  assert.equal(scenarioOf("backtest the 50 day average", 0), "deep");
  assert.equal(scenarioOf("what is this?", 1), "vision");
  assert.equal(scenarioOf("x".repeat(300), 0), "deep");
});

test("strength reads size, tier and Gemini version from the name", () => {
  assert.ok(strengthOf("gemini-3.8-flash") > strengthOf("gemini-3.5-flash-lite"));
  assert.ok(strengthOf("gemini-3.8-flash") > strengthOf("gemini-3.6-flash"));
  assert.ok(strengthOf("openai/gpt-oss-120b") > strengthOf("openai/gpt-oss-20b"));
  assert.ok(strengthOf("nvidia/nemotron-3-ultra-550b-a55b:free") > strengthOf("liquid/lfm-3-1.7b:free"));
  for (const id of ["gemini-3.8-flash", "x/y-1000b", "tiny"]) assert.ok(strengthOf(id) >= 0 && strengthOf(id) <= 10);
});

test("analysis goes to the strongest model, a quick ask can go to a faster one", () => {
  const h = new ModelHealth();
  const big = c("openrouter", "vendor/huge-550b:free");
  const small = c("groq", "vendor/small-8b");
  h.success(big, 30_000); // slow
  h.success(small, 800); // fast
  assert.equal(rank([small, big], "deep", h, 0)[0]!.model, big.model);
  assert.equal(rank([small, big], "quick", h, 0)[0]!.model, small.model);
});

test("pictures only go to models that can see them", () => {
  const h = new ModelHealth();
  const out = rank([c("groq", "text-only-70b"), c("gemini", "gemini-3.6-flash")], "vision", h, 0);
  assert.deepEqual(out.map((r) => r.model), ["gemini-3.6-flash"]);
});

test("a failed model rests, for longer when it isn't free than when it's busy", () => {
  const h = new ModelHealth();
  const a = c("gemini", "gemini-3.8-flash");
  const b = c("gemini", "gemini-3.6-flash");
  h.failure(a, "busy", 0);
  assert.equal(rank([a, b], "deep", h, 1000)[0]!.model, b.model, "the busy model goes last");
  assert.equal(rank([a, b], "deep", h, REST_MS.busy + 1)[0]!.resting, false, "and comes back after its rest");
  h.failure(a, "not_free", 0);
  assert.ok(h.resting(a, REST_MS.busy + 1), "a model with no free quota rests for hours");
});

test("free models come before the paid fallback", () => {
  const h = new ModelHealth();
  const out = rank([c("claude", "claude-opus-5-5", { strength: 9.5 }), c("gemini", "gemini-3.5-flash-lite")], "deep", h, 0);
  assert.equal(out[0]!.provider, "gemini");
  assert.equal(out[1]!.provider, "claude");
});

test("a rate limit rests as long as the provider asks, within bounds", () => {
  const h = new ModelHealth();
  const a = c("groq", "m");
  h.failure(a, "rate", 0, 60_000);
  assert.ok(h.resting(a, 59_000));
  assert.ok(!h.resting(a, 61_000));
});

test("errors are sorted by status and message", () => {
  assert.equal(classify(401, "invalid api key"), "auth");
  assert.equal(classify(400, "API key not valid. Please pass a valid API key."), "auth");
  assert.equal(classify(429, "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0"), "not_free");
  assert.equal(classify(429, "Rate limit reached, retry in 20s"), "rate");
  assert.equal(classify(503, "The model is overloaded"), "busy");
  assert.equal(classify(undefined, "TimeoutError The operation was aborted"), "busy");
  assert.equal(classify(400, "This model does not support tools"), "unsupported");
  assert.equal(classify(404, "model not found"), "unsupported");
  assert.equal(classify(400, "bad request"), "other");
});

test("a spent free quota and a request over the size limit are sorted apart from no free tier", () => {
  // What Gemini and Groq actually said on Dec 31.
  assert.equal(classify(429, "You exceeded your current quota, please check your plan and billing details."), "quota");
  assert.equal(
    classify(413, "Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 8485, please reduce your message size and try again. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing"),
    "too_large",
  );
  assert.equal(classify(429, "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0"), "not_free");
});

test("NVIDIA's list is cut to chat models", () => {
  const ids = [
    "meta/llama-3.3-70b-instruct",
    "nvidia/nv-embedqa-e5-v5",
    "nvidia/llama-3.2-nv-rerankqa-1b-v2",
    "meta/llama-guard-4-12b",
    "qwen/qwen3-235b-a22b",
    "deepseek-ai/deepseek-v3.1",
    "stabilityai/stable-diffusion-3-medium",
    "nvidia/llama-3.1-nemoguard-8b-content-safety",
    "openai/gpt-oss-120b",
    "bigcode/starcoder2-15b",
  ];
  assert.deepEqual(nvidiaChatModels(ids), ["meta/llama-3.3-70b-instruct", "qwen/qwen3-235b-a22b", "deepseek-ai/deepseek-v3.1", "openai/gpt-oss-120b"]);
});
