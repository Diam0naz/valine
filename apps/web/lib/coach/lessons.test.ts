import { test } from "node:test";
import assert from "node:assert/strict";
import { LESSONS, type LessonState } from "./lessons.ts";

const blank: LessonState = {
  panes: [{ symbol: "SOL", timeframe: "1h" }, { symbol: "JUP", timeframe: "1h" }],
  myLevels: 0, drills: 0, contextToday: false, plannedTrades: 0, exits: 0, reviews: 0, topicsRead: 0,
  labRuns: 0, labRules: 0, labCostTested: false, recordsSettled: 0, buysScored: 0,
};

test("lessons complete only when the task is done in the app", () => {
  assert.equal(LESSONS.filter((l) => l.check(blank)).length, 0);
  const done = (patch: Partial<LessonState>) => LESSONS.filter((l) => l.check({ ...blank, ...patch })).map((l) => l.id);
  assert.deepEqual(done({ panes: [{ symbol: "SOL", timeframe: "1h" }, { symbol: "SOL", timeframe: "4h" }] }), ["read-chart"]);
  assert.deepEqual(done({ myLevels: 1, drills: 1, contextToday: true }), ["levels", "call-first", "context"]);
  assert.deepEqual(done({ topicsRead: 2 }), [], "three briefs, not two");
  assert.ok(LESSONS.every((l) => l.teach.length && l.task && l.explain));
  assert.deepEqual(done({ labRuns: 2, labRules: 2, labCostTested: true }), ["overfit", "calmar", "costs"]);
  assert.deepEqual(done({ recordsSettled: 9, buysScored: 3 }), ["hold"], "ten settled results, not nine");
});
