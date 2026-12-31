import { test } from "node:test";
import assert from "node:assert/strict";
import { lookaheadCheck, run, targetNow, type Bar } from "./engine.ts";
import { PRESETS, buildRule, customChanges, describeCustom, parseCustom, presetParams, sweepValues, type CustomSpec } from "./rules.ts";
import { ema, macd, rsi, sma } from "./indicators.ts";

const DAY = 86_400;
// a long, wavy, trending series: enough to exercise every rule's entries and exits
const closes = Array.from({ length: 700 }, (_, i) => 100 * Math.exp(i / 900) * (1 + 0.18 * Math.sin(i / 23) + 0.06 * Math.sin(i / 3.7)));
const bars: Bar[] = closes.map((c, i) => {
  const o = i ? closes[i - 1]! : c;
  // closes land at varied points in the day's range, so close-in-range rules get their signals
  const f = (Math.sin(i * 1.7) + 1) / 2;
  return { time: 1_600_000_000 + i * DAY, open: o, high: Math.max(o, c) * (1 + 0.03 * f), low: Math.min(o, c) * (1 - 0.03 * (1 - f)), close: c };
});

test("every preset builds with its defaults, trades, and passes the look-ahead check", () => {
  for (const p of PRESETS) {
    const rule = p.build(presetParams(p));
    assert.deepEqual(lookaheadCheck(bars, rule), { ok: true }, `${p.id} peeks`);
    const r = run(bars, rule, { from: bars[320]!.time });
    assert.ok(r.metrics.trades >= 1, `${p.id} never trades`);
    assert.ok(r.metrics.maxDrawdown >= 0 && Number.isFinite(r.metrics.cagr), p.id);
    assert.ok(p.about.length > 20 && p.params.every((s) => s.min <= s.default && s.default <= s.max), `${p.id} metadata`);
  }
});

test("settings are clamped and snapped to their steps; sweeps stay in range", () => {
  const p = PRESETS.find((x) => x.id === "trend_sma")!;
  assert.deepEqual(presetParams(p, { n: 1000 }), { n: 300 });
  assert.deepEqual(presetParams(p, { n: 47 }), { n: 50 });
  assert.deepEqual(presetParams(p, { n: "junk" }), { n: 200 });
  const v = sweepValues(p, { n: 200 });
  assert.ok(v.includes(200) && v.length >= 5 && v.every((x) => x >= 20 && x <= 300));
});

test("indicators match textbook values on simple series", () => {
  const flat = bars.slice(0, 50).map((b) => ({ ...b, close: 10 }));
  assert.equal(sma(flat, 20), 10);
  assert.ok(Math.abs(ema(flat, 20)! - 10) < 1e-9);
  const up = Array.from({ length: 40 }, (_, i) => ({ ...bars[0]!, time: i, close: 100 + i }));
  assert.equal(rsi(up, 14), 100, "only gains");
  assert.ok(macd(up)!.line > 0);
});

test("custom rules: parsed from data, clamped, need a way in and out", () => {
  const spec = parseCustom({
    name: "Dip in trend",
    entry: [{ type: "above_ma", ma: "ema", n: 100 }, { type: "rsi_below", n: 2, level: 10 }],
    exit: [{ type: "rsi_above", n: 2, level: 70 }],
    stopPct: 8,
    sizePct: 500,
  }) as CustomSpec;
  assert.equal(spec.sizePct, 100, "size clamped to 100%: no leverage");
  assert.match(describeCustom(spec), /^Buy 100% when close above its 100-day EMA and RSI\(2\) below 10; sell on RSI\(2\) above 70, or a 8% stop\.$/);
  assert.deepEqual(parseCustom({ entry: [{ type: "eval", code: "x" }] }), { error: "Unknown condition in the rule." });
  assert.deepEqual(parseCustom({ entry: [], exit: [] }), { error: "A rule needs at least one condition to buy." });
  assert.match((parseCustom({ entry: [{ type: "new_high", n: 20 }] }) as { error: string }).error, /way out/);

  const built = buildRule({ kind: "custom", custom: spec });
  assert.ok(!("error" in built));
  if ("error" in built) return;
  assert.deepEqual(lookaheadCheck(bars, built.rule), { ok: true });
  assert.ok(run(bars, built.rule, { from: bars[200]!.time }).metrics.trades > 0);
});

test("stops, targets and max hold close a custom position", () => {
  const spec = parseCustom({ entry: [{ type: "change_above", n: 1, pct: -100 }], exit: [], maxDays: 3, sizePct: 50 }) as CustomSpec;
  const built = buildRule({ kind: "custom", custom: spec });
  if ("error" in built) throw new Error(built.error);
  const r = run(bars.slice(0, 40), built.rule, { costs: { feeBps: 0, spreadBps: 0 } });
  assert.ok(r.roundTrips.length >= 5, "in, out after 3 days, in again");
  assert.ok(r.metrics.exposure < 1);
});

test("targetNow replays a rule to where it stands today", () => {
  const p = PRESETS.find((x) => x.id === "three_averages")!;
  const t = targetNow(bars, p.build(presetParams(p)));
  assert.ok(t !== null && [0, 1 / 3, 2 / 3, 1].some((x) => Math.abs(x - t) < 1e-9));
  assert.equal(targetNow(bars.slice(0, 10), p.build(presetParams(p))), null, "not enough history");
});

test("a rule built from the chat says what had to change to fit", () => {
  const raw = {
    name: "RSI dip",
    entry: [{ type: "rsi_below", n: 14, level: 25 }, { type: "above_ma", n: 400, ma: "ema" }],
    exit: [{ type: "rsi_above" }],
    stopPct: 5,
    sizePct: 150,
  };
  const c = parseCustom(raw);
  assert.ok(!("error" in c));
  if ("error" in c) return;
  const notes = customChanges(raw, c);
  assert.ok(notes.some((n) => n.includes("400 is outside 2-300")));
  assert.ok(notes.some((n) => n.startsWith("RSI above: no period given")));
  assert.ok(notes.some((n) => n.startsWith("Size 150")));
  assert.equal(customChanges({ name: "x", entry: [{ type: "new_high", n: 20 }], maxDays: 10 }, parseCustom({ name: "x", entry: [{ type: "new_high", n: 20 }], maxDays: 10 }) as never).length, 0);
});
