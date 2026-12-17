import { test } from "node:test";
import assert from "node:assert/strict";
import { detect, lineValueAt } from "./signals.ts";
import type { Candle } from "../chart/types";
import type { Drawing } from "../terminal/model";

const T0 = 1_800_000_000;
function bars(closes: number[], volume = 100): Candle[] {
  return closes.map((c, i) => ({ time: T0 + i * 3600, open: closes[i - 1] ?? c, high: c + 0.1, low: c - 0.1, close: c, volume }));
}
const line = (tool: Drawing["tool"], points: { time: number; price: number }[], author: Drawing["author"] = "you"): Drawing => ({
  id: `d-${tool}`,
  tool,
  points,
  color: "#fff",
  width: 1,
  dash: "solid",
  author,
});

test("lineValueAt follows trendlines and rays, and stops at a segment's ends", () => {
  const tl = line("trendline", [{ time: T0, price: 10 }, { time: T0 + 3600, price: 20 }]);
  assert.equal(lineValueAt(tl, T0 + 1800), 15);
  assert.equal(lineValueAt(tl, T0 + 7200), null);
  const ray = { ...tl, tool: "ray" as const };
  assert.equal(lineValueAt(ray, T0 + 7200), 30);
  assert.equal(lineValueAt(ray, T0 - 3600), null);
  assert.equal(lineValueAt(line("hline", [{ time: T0, price: 5 }]), T0 + 99_999), 5);
});

test("detect fires once when price crosses a drawn level", () => {
  const candles = bars([9, 9.5, 9.8, 10.4]);
  const lvl = line("hline", [{ time: T0, price: 10 }]);
  const s = detect("SOL", "1h", candles, [lvl]);
  const cross = s.find((x) => x.kind === "cross");
  assert.ok(cross);
  assert.equal(cross.direction, "up");
  assert.equal(cross.drawingId, lvl.id);
  // No cross when both closes sit on one side.
  assert.equal(detect("SOL", "1h", bars([9, 9.5, 9.6, 9.7]), [lvl]).filter((x) => x.kind === "cross").length, 0);
});

test("detect sees a cross of a rising trendline that a flat level would miss", () => {
  const candles = bars([10, 10, 10, 10, 12]);
  const rising = line("ray", [{ time: T0, price: 9 }, { time: T0 + 3600, price: 9.6 }]);
  // At the last bar (T0 + 4h) the ray is at 11.4: previous close 10 was below, 12 is above.
  const s = detect("SOL", "1h", candles, [rising]);
  assert.ok(s.some((x) => x.kind === "cross" && x.direction === "up"));
});

test("detect reports zone entry and exit", () => {
  const zone = line("rect", [{ time: T0, price: 10 }, { time: T0 + 3600, price: 11 }]);
  assert.ok(detect("SOL", "1h", bars([9, 9.2, 9.5, 10.5]), [zone]).some((x) => x.kind === "zone" && x.text.startsWith("entered")));
  assert.ok(detect("SOL", "1h", bars([10, 10.2, 10.5, 11.5]), [zone]).some((x) => x.kind === "zone" && x.direction === "up"));
});

test("detect flags a volume spike and a 50-bar breakout, keyed per bar", () => {
  const closes = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3));
  closes.push(110);
  const candles = bars(closes);
  candles[candles.length - 1]!.volume = 1000;
  const s = detect("SOL", "1h", candles, []);
  assert.ok(s.some((x) => x.kind === "volume"));
  const b = s.find((x) => x.kind === "breakout");
  assert.ok(b);
  assert.equal(b.key, `breakout:${candles[candles.length - 1]!.time}:up`);
});
