import { test } from "node:test";
import assert from "node:assert/strict";
import { CORE_TOOLS, MAX_LEAN_TOOLS, leanPrompt, pickTools, trimTurns } from "./lean.ts";

test("a plain question gets only the core tools", () => {
  assert.deepEqual(pickTools("what's the SOL price?"), [...CORE_TOOLS]);
});

test("words point to the tools they need", () => {
  const t = pickTools("do technical analysis on this chart and draw the levels");
  assert.ok(t.includes("analyze_chart") && t.includes("update_chart"));
  assert.ok(pickTools("tell me if SOL drops 5%").includes("create_watch"));
  assert.ok(pickTools("backtest RSI on JUP").includes("run_backtest"));
  assert.ok(pickTools("rebalance my portfolio").includes("prepare_portfolio_plan"));
});

test("the list is capped", () => {
  const t = pickTools("analyze the chart, backtest it, alert me, review my trades, rebalance the portfolio, news, hype, yield");
  assert.equal(t.length, MAX_LEAN_TOOLS);
  assert.deepEqual(t.slice(0, 3), [...CORE_TOOLS]);
});

const FULL = [
  "You are Valine.",
  "Data:\n- call get_token_info",
  "Chart screenshots:\n- read the image",
  "Orders:\n- call propose_order",
  "Watchers:\n- create_watch alerts",
  "The terminal (all of it):\n- analyze_chart then update_chart",
  "Yield on stock tokens (get_yield, plan_overlay):\n- quote get_yield",
  "Teaching (the 80/20 split):\n- five calls",
  "Every market view ends with What would prove this wrong.",
].join("\n\n");

test("the slim prompt keeps the opening, the core, the named tools' sections and the closing", () => {
  const p = leanPrompt(FULL, [...CORE_TOOLS]);
  assert.ok(p.startsWith("You are Valine."));
  assert.ok(p.endsWith("What would prove this wrong."));
  assert.ok(p.includes("Data:") && p.includes("Orders:") && p.includes("The terminal"));
  assert.ok(!p.includes("Watchers:") && !p.includes("Yield on") && !p.includes("Teaching") && !p.includes("Chart screenshots"));
});

test("sections come back with their tools, pictures and a wish to learn", () => {
  assert.ok(leanPrompt(FULL, ["create_watch"]).includes("Watchers:"));
  assert.ok(leanPrompt(FULL, [], { images: true }).includes("Chart screenshots"));
  assert.ok(leanPrompt(FULL, [], { text: "explain what support means" }).includes("Teaching"));
});

test("a slim request keeps the recent turns, shortens old ones and starts with the user", () => {
  const turns = Array.from({ length: 13 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `${i} ${"x".repeat(3000)}` }));
  const t = trimTurns(turns);
  assert.ok(t.length <= 8);
  assert.equal(t[0]!.role, "user");
  assert.equal(t[t.length - 1]!.content, turns[12]!.content);
  assert.ok(t.slice(0, -1).every((x) => x.content.length <= 1_201));
});

test("asking to set up a rule offers the save and test tools", () => {
  const t = pickTools("set this up as a rule in my lab");
  assert.ok(t.includes("save_lab_rule") && t.includes("run_backtest"));
});

test("asking to remember something offers the memory tool", () => {
  assert.ok(pickTools("remember that I never trade memecoins on weekends").includes("remember_note"));
});
