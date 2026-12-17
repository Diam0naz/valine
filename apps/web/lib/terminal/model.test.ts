import { test } from "node:test";
import assert from "node:assert/strict";
import { describeTerminal, parseAgentDrawing, parseTerminalView, parseTime, AGENT_COLOR, LEVEL_COLORS } from "./model.ts";

test("parseTime takes seconds, milliseconds and ISO dates, and refuses nonsense", () => {
  assert.equal(parseTime(1_800_000_000), 1_800_000_000);
  assert.equal(parseTime(1_800_000_000_123), 1_800_000_000);
  assert.equal(parseTime("2027-01-15T00:00:00Z"), Date.UTC(2027, 0, 15) / 1000);
  assert.equal(parseTime(12), undefined);
  assert.equal(parseTime("soon"), undefined);
});

test("agent drawings: hline from a price, colours by kind, needs enough points", () => {
  const h = parseAgentDrawing({ tool: "hline", price: 182.5, kind: "support", text: "S1" });
  assert.ok(!("error" in h));
  if ("error" in h) return;
  assert.equal(h.author, "agent");
  assert.equal(h.points[0]!.price, 182.5);
  assert.equal(h.color, LEVEL_COLORS.support);
  assert.equal(h.text, "S1");

  const t = parseAgentDrawing({ tool: "trendline", points: [{ time: 1_800_000_000, price: 1 }, { time: 1_800_003_600, price: 2 }] });
  assert.ok(!("error" in t) && t.color === AGENT_COLOR && t.text === undefined);
  const r = parseAgentDrawing({ tool: "hline", price: 2, kind: "resistance" });
  assert.ok(!("error" in r) && r.text === "resistance");

  assert.ok("error" in parseAgentDrawing({ tool: "trendline", points: [{ time: 1_800_000_000, price: 1 }] }));
  assert.ok("error" in parseAgentDrawing({ tool: "pen", points: [] }), "the agent can't doodle");
  assert.ok("error" in parseAgentDrawing({ tool: "text", points: [{ time: 1_800_000_000, price: 1 }] }), "text needs text");
});

test("parseTerminalView keeps valid panes and drops junk", () => {
  const v = parseTerminalView({
    layout: "2h",
    activePane: 1,
    panes: [
      { pane: 0, symbol: "sol", timeframe: "1h", drawings: [{ id: "u1", tool: "hline", author: "you", points: [{ time: 1_800_000_000, price: 180 }] }] },
      { pane: 1, symbol: "JUP", timeframe: "15m", source: "onchain", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
      { pane: 9, symbol: "X", timeframe: "1h" },
      { pane: 2, symbol: "BONK", timeframe: "7m" },
    ],
    watchlist: ["sol", "", 5],
    activityTab: "pulse",
  });
  assert.ok(v);
  assert.equal(v.panes.length, 2);
  assert.equal(v.panes[0]!.symbol, "SOL");
  assert.equal(v.panes[1]!.source, "onchain");
  assert.deepEqual(v.watchlist, ["SOL"]);
  assert.equal(v.activityTab, "pulse");
  assert.match(describeTerminal(v), /pane 1 \(active\): JUP on-chain 15m/);
  assert.equal(parseTerminalView({ layout: "9", panes: [] }), null);
});
