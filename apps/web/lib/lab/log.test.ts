import { test } from "node:test";
import assert from "node:assert/strict";
import { addToLog, judge, logSummary, type Evidence, type LogEntry } from "./log.ts";
import { historyCheck } from "./luck.ts";

const GOOD: Evidence = {
  test: "walkforward",
  cagr: 0.4,
  beatsHold: true,
  trades: 40,
  lookaheadOk: true,
  luckPass: true,
  trials: 3,
  history: historyCheck(2.5, 2),
  windows: { n: 6, beatHold: 5 },
};

test("an idea survives only by passing every check, on walk-forward", () => {
  assert.equal(judge(GOOD).fate, "survived");
  assert.equal(judge({ ...GOOD, test: "single", windows: undefined }).fate, "unproven", "one unseen block isn't enough");
});

test("hard failures kill an idea, strictest first", () => {
  assert.equal(judge({ ...GOOD, lookaheadOk: false, cagr: -1 }).reason.includes("look-ahead"), true);
  assert.equal(judge({ ...GOOD, cagr: -0.1 }).fate, "died");
  assert.equal(judge({ ...GOOD, beatsHold: false }).fate, "died");
  assert.equal(judge({ ...GOOD, windows: { n: 6, beatHold: 2 } }).fate, "died");
});

test("doubts leave an idea unproven: few trades, luck, short history", () => {
  assert.equal(judge({ ...GOOD, trades: 6 }).fate, "unproven");
  assert.equal(judge({ ...GOOD, luckPass: false }).fate, "unproven");
  assert.equal(judge({ ...GOOD, luckPass: null }).fate, "unproven");
  const short = judge({ ...GOOD, history: historyCheck(1, 3) });
  assert.equal(short.fate, "unproven");
  assert.match(short.reason, /9\.0 years/);
});

test("the log keeps one entry per idea, newest first, and keeps the user's note", () => {
  const e = (key: string, at: number, note?: string): LogEntry => ({ key, at, token: "SOL", name: key, test: "single", fate: "died", reason: "r", note });
  let log = addToLog([], e("a", 1, "expected a loss"));
  log = addToLog(log, e("b", 2));
  log = addToLog(log, e("a", 3));
  assert.deepEqual(log.map((x) => x.key), ["a", "b"]);
  assert.equal(log[0]!.note, "expected a loss");
  assert.equal(addToLog(log, e("c", 4), 2).length, 2);
  assert.match(logSummary(log), /2 ideas, 0 survived, 0 unproven, 2 died/);
});
