import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMention, completeSlash, filterMentions, mentionAt, runCommand, type Mention } from "./commands.ts";

const ctx = { activePane: 1, activeSymbol: "JUP" };

test("slash completion only while typing the name", () => {
  assert.deepEqual(completeSlash("/an").map((c) => c.name), ["analyze"]);
  assert.ok(completeSlash("/").length > 10);
  assert.deepEqual(completeSlash("/analyze SOL"), []);
  assert.deepEqual(completeSlash("hello"), []);
});

test("local commands become terminal actions", () => {
  assert.deepEqual(runCommand("/tf 15m", ctx), { kind: "actions", actions: [{ type: "pane", pane: 1, timeframe: "15m" }], note: "Pane 2 on 15m" });
  const lay = runCommand("/layout 4 sol jup bonk", ctx);
  assert.equal(lay?.kind, "actions");
  assert.deepEqual(lay?.kind === "actions" && lay.actions[0], {
    type: "layout",
    layout: "4",
    panes: [{ pane: 0, symbol: "SOL" }, { pane: 1, symbol: "JUP" }, { pane: 2, symbol: "BONK" }],
  });
  assert.equal(runCommand("/tf 2h", ctx)?.kind, "error");
  assert.deepEqual(runCommand("/pulse off", ctx), { kind: "pulse", on: false });
  assert.equal(runCommand("hello", ctx), null);
});

test("agent commands expand into readable prompts", () => {
  assert.deepEqual(runCommand("/buy $20 SOL", ctx), { kind: "prompt", text: "Buy $20 of SOL" });
  assert.deepEqual(runCommand("/sell 50% ", ctx), { kind: "prompt", text: "Sell 50% of my JUP" });
  assert.deepEqual(runCommand("/buy 1.5k", ctx), { kind: "prompt", text: "Buy $1500 of JUP" });
  assert.deepEqual(runCommand("/watch sol < 180 and have a $20 buy ready", ctx), {
    kind: "prompt",
    text: "Tell me if SOL drops below $180, and have a $20 buy ready",
  });
  assert.match((runCommand("/analyze", ctx) as { text: string }).text, /JUP \(the active chart\)/);
  assert.match((runCommand("/yield SPYx $500", ctx) as { text: string }).text, /SPYx .* \$500/);
});

test("mentions: $ for tokens (not money), @ for anything", () => {
  assert.deepEqual(mentionAt("buy $ju", 7), { trigger: "$", query: "ju", start: 4 });
  assert.equal(mentionAt("buy $20", 7), null);
  assert.equal(mentionAt("email@x", 7), null);
  const all: Mention[] = [
    { label: "JUP", insert: "$JUP", group: "token" },
    { label: "pane 2", insert: "pane 2 (JUP 1h)", hint: "JUP", group: "pane" },
    { label: "SOL", insert: "$SOL", group: "token" },
  ];
  assert.deepEqual(filterMentions("$", "ju", all).map((m) => m.label), ["JUP"]);
  assert.deepEqual(filterMentions("@", "ju", all).map((m) => m.label), ["JUP", "pane 2"]);
  assert.deepEqual(applyMention("buy $ju now", { start: 4, query: "ju" }, all[0]!), { text: "buy $JUP  now", caret: 9 });
});

test("portfolio commands prepare plans, never trades", () => {
  assert.deepEqual((runCommand("/exit 50 bonk wif", ctx) as { actions: unknown[] }).actions, [{ type: "portfolio", plan: "exit", sharePct: 50, symbols: ["BONK", "WIF"] }]);
  assert.deepEqual((runCommand("/exit", ctx) as { actions: unknown[] }).actions, [{ type: "portfolio", plan: "exit" }]);
  assert.deepEqual((runCommand("/rebalance defensive", ctx) as { actions: unknown[] }).actions, [{ type: "portfolio", plan: "rebalance", preset: "defensive" }]);
  assert.equal(runCommand("/rebalance yolo", ctx)?.kind, "error");
});
