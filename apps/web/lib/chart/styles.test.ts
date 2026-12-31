import { test } from "node:test";
import assert from "node:assert/strict";
import { heikinAshi, parseChartStyle, tailFrom } from "./styles.ts";
import { STUDY_TYPES, computeStudy, parseStudy, studyLabel } from "./analysis.ts";
import type { Candle } from "./types";

const bar = (time: number, o: number, h: number, l: number, c: number, v = 10): Candle => ({ time, open: o, high: h, low: l, close: c, volume: v });

test("Heikin Ashi averages each bar and opens at the previous HA bar's midpoint", () => {
  const ha = heikinAshi([bar(1, 10, 12, 9, 11), bar(2, 11, 14, 10, 13)]);
  assert.equal(ha[0]!.close, (10 + 12 + 9 + 11) / 4);
  assert.equal(ha[0]!.open, (10 + 11) / 2);
  assert.equal(ha[1]!.open, (ha[0]!.open + ha[0]!.close) / 2);
  assert.equal(ha[1]!.close, (11 + 14 + 10 + 13) / 4);
  for (const h of ha) {
    assert.ok(h.high >= Math.max(h.open, h.close));
    assert.ok(h.low <= Math.min(h.open, h.close));
  }
});

test("tailFrom gives the last drawn bar and everything after it", () => {
  const items = [1, 2, 3, 4, 5].map((time) => ({ time }));
  assert.deepEqual(tailFrom(items, 4).map((x) => x.time), [4, 5]);
  assert.deepEqual(tailFrom(items, 5).map((x) => x.time), [5]);
  assert.deepEqual(tailFrom(items, 2.5).map((x) => x.time), [3, 4, 5]);
  assert.equal(tailFrom(items, null).length, 5);
  assert.equal(tailFrom(items, 9).length, 0);
});

test("chart styles parse by name only", () => {
  assert.equal(parseChartStyle("heikin"), "heikin");
  assert.equal(parseChartStyle("renko"), undefined);
});

function series(n: number): Candle[] {
  const out: Candle[] = [];
  let p = 100;
  for (let i = 0; i < n; i++) {
    const c = p + Math.sin(i / 5) * 3 + (i % 7) - 3;
    out.push(bar(i * 3600, p, Math.max(p, c) + 1, Math.min(p, c) - 1, c, 100 + (i % 11) * 10));
    p = c;
  }
  return out;
}

test("every indicator computes finite values on enough bars, with ordered times", () => {
  const c = series(300);
  for (const type of STUDY_TYPES) {
    const { lines } = computeStudy({ type }, c);
    assert.ok(lines.length > 0, type);
    for (const ln of lines) {
      assert.ok(ln.points.some((p) => Number.isFinite(p.value)), `${type} ${ln.key} has values`);
      for (let i = 1; i < ln.points.length; i++) assert.ok(ln.points[i]!.time > ln.points[i - 1]!.time, `${type} ${ln.key} times ascend`);
    }
  }
});

test("bounded oscillators stay in their ranges", () => {
  const c = series(300);
  const within = (type: (typeof STUDY_TYPES)[number], lo: number, hi: number) => {
    for (const ln of computeStudy({ type }, c).lines)
      for (const p of ln.points) if (Number.isFinite(p.value)) assert.ok(p.value >= lo - 1e-9 && p.value <= hi + 1e-9, `${type} ${ln.key} ${p.value}`);
  };
  within("stochrsi", 0, 100);
  within("mfi", 0, 100);
  within("willr", -100, 0);
  within("adx", 0, 100);
});

test("studies keep their own period and label", () => {
  assert.deepEqual(parseStudy({ type: "cci", period: 30 }), { type: "cci", period: 30 });
  assert.deepEqual(parseStudy({ type: "psar", period: 30 }), { type: "psar" });
  assert.deepEqual(parseStudy({ type: "hma", period: 1 }), { type: "hma", period: 21 });
  assert.equal(studyLabel({ type: "keltner", period: 20 }), "KC 20 2");
  assert.equal(studyLabel({ type: "willr", period: 14 }), "%R 14");
});
