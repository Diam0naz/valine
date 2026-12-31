import { test } from "node:test";
import assert from "node:assert/strict";
import { addNote, neighbours, noteFromText, notesFromJournal, notesFromLabLog, recall, tagsOf, type MemoryNote } from "./graph.ts";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

test("tags come from token symbols and the ideas a note talks about", () => {
  const t = tagsOf("RSI dips on $jup failed twice; I chased SOL breakouts");
  assert.ok(t.includes("JUP") && t.includes("SOL"));
  assert.ok(t.includes("rsi") && t.includes("dip buying") && t.includes("breakout") && t.includes("fomo"));
  assert.ok(!t.includes("RSI"));
  assert.ok(tagsOf("how is bonk doing", ["BONK"]).includes("BONK"));
});

const note = (text: string, daysAgo: number, source: MemoryNote["source"] = "you"): MemoryNote => ({ ...noteFromText(text, NOW - daysAgo * DAY)!, source });

test("recall finds the notes that bear on the message and leaves the rest", () => {
  const notes = [note("RSI dips failed on JUP twice", 3), note("I never trade on weekends", 10), note("Breakouts on BONK worked when volume was high", 5)];
  const got = recall(notes, { text: "should I buy the JUP dip at RSI 28?" }, NOW);
  assert.equal(got[0]!.text, "RSI dips failed on JUP twice");
  assert.ok(!got.some((n) => n.text.includes("weekends")));
  assert.deepEqual(recall(notes, { text: "hello" }, NOW), []);
});

test("the graph links tags that share notes, so a neighbour's note comes back too", () => {
  const notes = [note("JUP breakouts fail at resistance", 2), note("Resistance flips: wait for a retest", 4)];
  assert.equal(neighbours(notes).get("JUP")!.get("resistance"), 1);
  const got = recall(notes, { text: "JUP is breaking out" }, NOW);
  assert.equal(got.length, 2);
});

test("your own words and recent notes rank first", () => {
  const notes = [note("RSI on SOL is noisy", 200, "backtest"), note("RSI on SOL: wait for the close", 1, "you")];
  assert.equal(recall(notes, { text: "SOL RSI" }, NOW)[0]!.source, "you");
});

test("reviewed trades and the strategy log become notes", () => {
  const j = notesFromJournal([
    { id: "a", at: NOW, mode: "paper", side: "buy", symbol: "JUP", status: "filled", thesis: "RSI dip", review: { thesis: "wrong", followed: false, lesson: "Don't move the stop", at: NOW } },
    { id: "b", at: NOW, mode: "paper", side: "buy", symbol: "SOL", status: "filled" },
  ]);
  assert.equal(j.length, 1);
  assert.match(j[0]!.text, /Paper buy JUP: thesis was wrong, broke the plan\. Lesson: Don't move the stop/);
  assert.ok(j[0]!.tags.includes("JUP") && j[0]!.tags.includes("stop"));
  const l = notesFromLabLog([{ key: "k", at: NOW, token: "JUP", name: "RSI dip", fate: "died", reason: "Lost to holding after costs." }]);
  assert.ok(l[0]!.tags.includes("backtest") && l[0]!.tags.includes("rsi"));
});

test("saved notes stay tidy: newest first, no repeats, capped", () => {
  let list: MemoryNote[] = [];
  list = addNote(list, note("No trades on weekends", 2));
  list = addNote(list, note("no trades on weekends!", 1));
  assert.equal(list.length, 1);
  for (let i = 0; i < 5; i++) list = addNote(list, note(`note ${i}`, 0), 3);
  assert.equal(list.length, 3);
});
