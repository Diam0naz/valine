"use client";

// Ported from attention-fi app/trading_terminal/src/components/chart/ChartPane.tsx.
// Kept: the lightweight-charts 4.2 setup, candle + volume series, history/live
// updates, left-edge backfill, OHLCV legend and bar-close countdown.
// Dropped: chart types and multi-pane sync. Drawings live in ./drawing/DrawingLayer.

import { registerChart } from "@/lib/chart/snapshot";
import {
  ColorType,
  createChart,
  CrosshairMode,
  LineStyle,
  PriceScaleMode,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LogicalRange,
  type MouseEventParams,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import type { CandleFeed } from "@/lib/chart/feed";
import { fmtCompact, fmtCountdown, fmtPercent, fmtPrice } from "@/lib/chart/format";
import { readChartTheme, type ChartTheme } from "@/lib/chart/theme";
import { computeStudy, isOscillator, type Study } from "@/lib/chart/analysis";
import type { Candle } from "@/lib/chart/types";
import { DrawingLayer } from "./drawing/DrawingLayer";
import { MoodBadge } from "./MoodBadge";
import { findAnchor, pctFromAnchor, scaled, stickyRange, type Anchor, type PriceRange } from "@/lib/chart/steady";
import { SCALE_ON, SCROLL_ON, clampRange, isInteractive, moved, panRange, setInteractive, wheelPixels, zoomRange } from "@/lib/chart/viewport";

const BACKFILL_TRIGGER_BARS = 60;

function ts(t: number): UTCTimestamp {
  return t as UTCTimestamp;
}

function toCandleData(candles: Candle[]): CandlestickData[] {
  return candles.map((c) => ({ time: ts(c.time), open: c.open, high: c.high, low: c.low, close: c.close }));
}

function toVolumeData(candles: Candle[], theme: ChartTheme): HistogramData[] {
  return candles.map((c) => ({
    time: ts(c.time),
    value: c.volume,
    color: c.close >= c.open ? theme.upMuted : theme.downMuted,
  }));
}

/** A horizontal price line: a watch level, an entry, or an invalidation level. */
export interface ChartLine {
  price: number;
  tone: "up" | "down" | "accent" | "warn";
  title: string;
  dotted?: boolean;
  /** identifies the line to `onLineDrag` */
  id?: string;
  /** the user can drag it up and down; `onLineDrag` gets the new price when they let go */
  draggable?: boolean;
}

/** A trade on this token (an arrow on the bar it happened in), or a lab rule's change (a dot). */
export interface TradeMarker {
  /** unix seconds */
  time: number;
  side: "buy" | "sell";
  text: string;
  kind?: "trade" | "rule";
}

/** Another token drawn over this one, scaled to meet it at a fixed bar (lib/chart/steady): its label reads % change from there. */
export interface CompareOverlay {
  feed: CandleFeed;
  label: string;
}

const COMPARE_COLOR = "#7aa2f7";

/** How close (px) a press must be to a draggable line to grab it. */
const GRAB_PX = 6;

/** Study colours, in order of the studies on the chart. */
const STUDY_COLORS = ["#7aa2f7", "#c678dd", "#56b6c2", "#e5c07b", "#98c379"];
const WARN = "#e5b84d";
/** Levels further than this from the last price don't stretch the price scale. */
const AUTOSCALE_REACH = 0.3;
const OSC_BAND = 0.16;

export function ChartPane({
  feed,
  symbol,
  label,
  chartKey,
  active = true,
  lines = [],
  studies = [],
  markers = [],
  onLineDrag,
  scale = "linear",
  compare = null,
  picking = false,
  onPick,
}: {
  feed: CandleFeed;
  symbol: string;
  /** legend text, e.g. SOL/USDT; defaults to the symbol */
  label?: string;
  /** whose drawings to show (lib/terminal chartKey) */
  chartKey: string;
  /** the active pane takes drawing input and shortcuts */
  active?: boolean;
  lines?: ChartLine[];
  studies?: Study[];
  markers?: TradeMarker[];
  onLineDrag?: (id: string, price: number) => void;
  scale?: "linear" | "log";
  compare?: CompareOverlay | null;
  /** waiting for a click on a bar (where a replay starts) */
  picking?: boolean;
  onPick?: (time: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  /** the main series' last autoscale range, for the sticky axis; null refits */
  const axisRef = useRef<PriceRange | null>(null);
  const compareTextRef = useRef<HTMLSpanElement | null>(null);
  const rebaseRef = useRef<(() => void) | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const countdownRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const [ready, setReady] = useState<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>(null);

  /* ----- chart lifecycle ------------------------------------------------ */

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const t = readChartTheme();
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: t.text,
        fontFamily: t.fontNum,
        fontSize: 10,
        attributionLogo: false,
      },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: t.crosshair, width: 1, style: LineStyle.LargeDashed, labelBackgroundColor: t.accent },
        horzLine: { color: t.crosshair, width: 1, style: LineStyle.LargeDashed, labelBackgroundColor: t.accent },
      },
      // fixLeftEdge: no blank space before the oldest bar. The wheel is handled below, slower than the library.
      timeScale: { borderColor: t.border, timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 7, fixLeftEdge: true },
      handleScroll: SCROLL_ON,
      handleScale: SCALE_ON,
      rightPriceScale: { borderColor: t.border, scaleMargins: { top: 0.08, bottom: 0.2 } },
      localization: { priceFormatter: (p: number) => fmtPrice(p) },
    });
    seriesRef.current = chart.addCandlestickSeries({
      upColor: t.up,
      downColor: t.down,
      borderUpColor: t.up,
      borderDownColor: t.down,
      wickUpColor: t.up,
      wickDownColor: t.down,
    });
    volumeRef.current = chart.addHistogramSeries({
      priceScaleId: "vol",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
    chartRef.current = chart;
    setReady({ chart, series: seriesRef.current });
    const unregister = paneRef.current ? registerChart(paneRef.current, chart) : () => {};

    // The viewport: our own wheel (slower zoom and pan) and limits on every move, the library's own
    // drags included: not left of the oldest bar, not far right of the latest (lib/chart/viewport).
    const bars = () => seriesRef.current?.data().length ?? 0;
    let clamping = false;
    const keepInside = (r: LogicalRange | null) => {
      const n = bars();
      if (!r || clamping || n < 2) return;
      const c = clampRange({ from: r.from, to: r.to }, n);
      if (!moved(c, r)) return;
      clamping = true;
      chart.timeScale().setVisibleLogicalRange(c);
      clamping = false;
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(keepInside);
    const onWheel = (e: WheelEvent) => {
      const n = bars();
      const r = chart.timeScale().getVisibleLogicalRange();
      if (!isInteractive(chart) || !r || n < 2) return;
      e.preventDefault();
      const { dx, dy } = wheelPixels(e, window.innerHeight);
      const range = { from: r.from, to: r.to };
      let next;
      if (Math.abs(dx) > Math.abs(dy) || e.shiftKey) {
        const px = chart.timeScale().width() / Math.max(1, range.to - range.from);
        next = panRange(range, Math.abs(dx) > Math.abs(dy) ? dx : dy, px, n);
      } else {
        const x = e.clientX - el.getBoundingClientRect().left;
        next = zoomRange(range, chart.timeScale().coordinateToLogical(x) ?? range.to, dy, n);
      }
      if (moved(next, range)) chart.timeScale().setVisibleLogicalRange(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(keepInside);
      unregister();
      setReady(null);
      chartRef.current = null;
      seriesRef.current = null;
      volumeRef.current = null;
      chart.remove();
    };
  }, []);

  /* ----- data flow ------------------------------------------------------ */

  useEffect(() => {
    function pushHistory() {
      seriesRef.current?.setData(toCandleData(feed.candles));
      volumeRef.current?.setData(toVolumeData(feed.candles, readChartTheme()));
      updateLegendToLast();
    }
    function pushLive() {
      const bar = feed.candles[feed.candles.length - 1];
      if (!bar || !seriesRef.current) return;
      seriesRef.current.update({ time: ts(bar.time), open: bar.open, high: bar.high, low: bar.low, close: bar.close });
      const t = readChartTheme();
      volumeRef.current?.update({
        time: ts(bar.time),
        value: bar.volume,
        color: bar.close >= bar.open ? t.upMuted : t.downMuted,
      });
      updateLegendToLast();
    }
    const unsub = feed.subscribe((event) => (event === "history" ? pushHistory() : pushLive()));
    pushHistory(); // clears the previous symbol's bars right away
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed]);

  /* ----- infinite history scroll ---------------------------------------- */

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const onRange = (range: LogicalRange | null) => {
      if (range && range.from < BACKFILL_TRIGGER_BARS) void feed.loadOlder();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    return () => chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
  }, [feed]);

  /* ----- crosshair legend ------------------------------------------------ */

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const onMove = (param: MouseEventParams) => {
      const time = typeof param.time === "number" ? param.time : null;
      const bar = time !== null ? findCandle(feed.candles, time) : null;
      if (bar) updateLegend(bar);
      else updateLegendToLast();
    };
    chart.subscribeCrosshairMove(onMove);
    return () => chart.unsubscribeCrosshairMove(onMove);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed]);

  function updateLegendToLast() {
    const last = feed.candles[feed.candles.length - 1];
    const el = legendRef.current;
    if (last) updateLegend(last);
    else el?.querySelectorAll<HTMLSpanElement>("[data-cell]").forEach((c) => (c.textContent = ""));
  }

  function updateLegend(bar: Candle) {
    const el = legendRef.current;
    if (!el) return;
    const color = bar.close >= bar.open ? "var(--tk-up)" : "var(--tk-down)";
    const changePct = bar.open !== 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;
    const values: Record<string, string> = {
      o: fmtPrice(bar.open),
      h: fmtPrice(bar.high),
      l: fmtPrice(bar.low),
      c: fmtPrice(bar.close),
      v: fmtCompact(bar.volume),
      chg: fmtPercent(changePct),
    };
    el.querySelectorAll<HTMLSpanElement>("[data-cell]").forEach((cell) => {
      const key = cell.dataset["cell"];
      if (key && values[key] !== undefined) {
        cell.textContent = values[key];
        cell.style.color = color;
      }
    });
  }

  /* ----- countdown to bar close ------------------------------------------ */

  useEffect(() => {
    const timer = setInterval(() => {
      const el = countdownRef.current;
      const series = seriesRef.current;
      const last = feed.candles[feed.candles.length - 1];
      if (!el || !series) return;
      // No bar, or the last bar closed long ago (a replay, or saved candles): no countdown.
      if (!last || last.time + feed.barSeconds * 2 < Date.now() / 1000) {
        el.style.display = "none";
        return;
      }
      el.textContent = fmtCountdown(last.time + feed.barSeconds - Date.now() / 1000);
      const coord = series.priceToCoordinate(last.close);
      if (coord === null) {
        el.style.display = "none";
      } else {
        el.style.display = "block";
        el.style.top = `${coord + 10}px`;
        el.style.background = last.close >= last.open ? "var(--tk-up)" : "var(--tk-down)";
      }
    }, 500);
    return () => clearInterval(timer);
  }, [feed]);

  /* ----- price lines (from the terminal's order / position lines) ------- */

  const linesKey = JSON.stringify(lines);
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const t = readChartTheme();
    const parsed = JSON.parse(linesKey) as ChartLine[];
    // Stretch the price scale to include levels near the price, so drawn levels stay on screen, and
    // hold the axis still unless the bars would leave it (lib/chart/steady stickyRange).
    series.applyOptions({
      autoscaleInfoProvider: (original: () => { priceRange: PriceRange } | null) => {
        const res = original();
        const last = feed.candles[feed.candles.length - 1]?.close;
        if (!res || !last) return res;
        for (const l of parsed) {
          if (Math.abs(l.price - last) / last > AUTOSCALE_REACH) continue;
          res.priceRange.minValue = Math.min(res.priceRange.minValue, l.price);
          res.priceRange.maxValue = Math.max(res.priceRange.maxValue, l.price);
        }
        res.priceRange = stickyRange(axisRef.current, res.priceRange);
        axisRef.current = res.priceRange;
        return res;
      },
    });
    const made: IPriceLine[] = parsed.map((l) =>
      series.createPriceLine({
        price: l.price,
        color: l.tone === "up" ? t.up : l.tone === "down" ? t.down : l.tone === "warn" ? WARN : t.accent,
        lineWidth: l.draggable ? 2 : 1,
        lineStyle: l.dotted ? LineStyle.SparseDotted : LineStyle.Dashed,
        axisLabelVisible: true,
        title: l.draggable ? `${l.title} ⇕` : l.title,
      }),
    );
    dragLines.current = parsed.flatMap((l, i) => (l.draggable && l.id ? [{ id: l.id, title: l.title, price: l.price, line: made[i]! }] : []));
    return () => {
      dragLines.current = [];
      if (seriesRef.current !== series) return; // chart already torn down
      for (const l of made) series.removePriceLine(l);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesKey, feed]);

  /* ----- dragging lines: wrong-if, target, watch levels ------------------ */

  const dragLines = useRef<{ id: string; title: string; price: number; line: IPriceLine }[]>([]);
  const onDragRef = useRef(onLineDrag);
  onDragRef.current = onLineDrag;
  useEffect(() => {
    const pane = paneRef.current;
    const plot = containerRef.current;
    if (!pane || !plot || !ready) return;
    const { chart, series } = ready;
    let drag: { id: string; title: string; line: IPriceLine; price: number; pointer: number } | null = null;
    const yOf = (e: PointerEvent) => e.clientY - plot.getBoundingClientRect().top;
    const near = (e: PointerEvent) => {
      const y = yOf(e);
      let best: (typeof dragLines.current)[number] | null = null;
      let bestD = GRAB_PX + 1;
      for (const l of dragLines.current) {
        const ly = series.priceToCoordinate(l.price);
        if (ly === null) continue;
        const d = Math.abs(ly - y);
        if (d < bestD) {
          best = l;
          bestD = d;
        }
      }
      return best;
    };
    // Capture phase on the pane: runs before the drawing layer, so a press on a draggable line moves
    // the line and nothing else; any other press goes on to the drawing tools as before.
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || pane.classList.contains("picking")) return;
      const hit = near(e);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { id: hit.id, title: hit.title, line: hit.line, price: hit.price, pointer: e.pointerId };
      pane.setPointerCapture(e.pointerId);
      setInteractive(chart, false);
      pane.classList.add("dragging-line");
    };
    const onMove = (e: PointerEvent) => {
      if (!drag) {
        pane.classList.toggle("over-line", near(e) !== null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const p = series.coordinateToPrice(yOf(e));
      if (p === null || !(p > 0)) return;
      drag.price = p;
      drag.line.applyOptions({ price: p, title: `${drag.title} ${fmtPrice(p)}` });
    };
    const end = (e: PointerEvent, commit: boolean) => {
      if (!drag) return;
      e.stopPropagation();
      const d = drag;
      drag = null;
      if (pane.hasPointerCapture(e.pointerId)) pane.releasePointerCapture(e.pointerId);
      setInteractive(chart, true);
      pane.classList.remove("dragging-line");
      if (commit) onDragRef.current?.(d.id, d.price);
    };
    const onUp = (e: PointerEvent) => end(e, true);
    const onCancel = (e: PointerEvent) => end(e, false);
    pane.addEventListener("pointerdown", onDown, true);
    pane.addEventListener("pointermove", onMove, true);
    pane.addEventListener("pointerup", onUp, true);
    pane.addEventListener("pointercancel", onCancel, true);
    return () => {
      pane.removeEventListener("pointerdown", onDown, true);
      pane.removeEventListener("pointermove", onMove, true);
      pane.removeEventListener("pointerup", onUp, true);
      pane.removeEventListener("pointercancel", onCancel, true);
    };
  }, [ready]);

  /* ----- trade markers: buys and sells on the bars they happened in ------ */

  const markersKey = JSON.stringify(markers);
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const t = readChartTheme();
    const list = JSON.parse(markersKey) as TradeMarker[];
    const apply = () => {
      const bars = feed.candles;
      if (!bars.length) return;
      const step = feed.barSeconds;
      const first = bars[0]!.time;
      const last = bars[bars.length - 1]!.time;
      // Each trade goes on the bar it fell in; trades before the loaded history are left off.
      const out = list
        .filter((m) => m.time >= first && m.time < last + step)
        .map((m) => {
          const at = first + Math.floor((m.time - first) / step) * step;
          const rule = m.kind === "rule";
          return {
            time: at as UTCTimestamp,
            position: m.side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
            shape: rule ? ("circle" as const) : m.side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
            color: rule ? t.accent : m.side === "buy" ? t.up : t.down,
            text: m.text,
          };
        })
        .sort((a, b) => a.time - b.time);
      series.setMarkers(out);
    };
    apply();
    // Reapply on new history, and when a live update adds a bar (a replay stepping forward reveals trades).
    let count = feed.candles.length;
    const off = feed.subscribe((ev) => {
      if (ev === "history" || feed.candles.length !== count) apply();
      count = feed.candles.length;
    });
    return () => {
      off();
      if (seriesRef.current === series) series.setMarkers([]);
    };
  }, [markersKey, feed]);

  /* ----- price axis: linear or log, in this token's price ---------------- */

  // The library's percentage mode re-based both lines to the first bar on screen at every scroll,
  // which made comparing jump around: the axis stays in price and the other token is scaled instead.
  useEffect(() => {
    if (!ready) return;
    axisRef.current = null;
    ready.chart.priceScale("right").applyOptions({ mode: scale === "log" ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
  }, [ready, scale]);
  // A new token, timeframe or comparison refits the axis once.
  useEffect(() => {
    axisRef.current = null;
  }, [feed, compare?.feed]);

  /* ----- compare overlay: another token, meeting this one at a fixed bar ---- */

  const compareFeed = compare?.feed ?? null;
  const compareLabel = compare?.label ?? "";
  useEffect(() => {
    if (!ready || !compareFeed) return;
    const { chart } = ready;
    let anchor: Anchor | null = null;
    /** where the comparison starts: the left edge of the view when it was turned on, then fixed */
    let from: number | null = null;
    let axis: PriceRange | null = null;
    const line = chart.addLineSeries({
      priceScaleId: "right",
      color: COMPARE_COLOR,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
      title: compareLabel,
      // its label reads % change from the anchor; the axis stays in this token's price
      priceFormat: { type: "custom", minMove: 1e-9, formatter: (p: number) => (anchor ? fmtPercent(pctFromAnchor(p, anchor)) : fmtPrice(p)) },
      autoscaleInfoProvider: (original: () => { priceRange: PriceRange } | null) => {
        const res = original();
        if (!res) return res;
        res.priceRange = stickyRange(axis, res.priceRange);
        axis = res.priceRange;
        return res;
      },
    });
    const leftEdge = () => {
      const r = chart.timeScale().getVisibleRange();
      if (typeof r?.from === "number") return r.from;
      return feed.candles[Math.max(0, feed.candles.length - 150)]?.time ?? null;
    };
    const text = () => {
      const el = compareTextRef.current;
      if (!el) return;
      const mine = feed.candles[feed.candles.length - 1]?.close;
      const theirs = compareFeed.candles[compareFeed.candles.length - 1]?.close;
      if (!anchor || mine === undefined || theirs === undefined) {
        el.textContent = `vs ${compareLabel}: no shared bars yet`;
        return;
      }
      const when = new Date(anchor.time * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
      el.textContent = `since ${when}: ${symbol} ${fmtPercent(pctFromAnchor(mine, anchor))} · ${compareLabel} ${fmtPercent(pctFromAnchor(scaled(theirs, anchor), anchor))}`;
    };
    const all = () => {
      if (from === null) from = leftEdge();
      anchor = from === null ? null : (findAnchor(feed.candles, compareFeed.candles, from) ?? findAnchor(feed.candles, compareFeed.candles, -Infinity));
      const a = anchor;
      line.setData(a ? compareFeed.candles.map((c) => ({ time: ts(c.time), value: scaled(c.close, a) })) : []);
      line.setMarkers(a ? [{ time: ts(a.time), position: "inBar", shape: "circle", color: COMPARE_COLOR, size: 0.6 }] : []);
      axis = null;
      text();
    };
    rebaseRef.current = () => {
      from = leftEdge();
      axisRef.current = null;
      all();
    };
    all();
    const offOther = compareFeed.subscribe((ev) => {
      if (ev === "history") return all();
      const c = compareFeed.candles[compareFeed.candles.length - 1];
      if (c && anchor) line.update({ time: ts(c.time), value: scaled(c.close, anchor) });
      text();
    });
    const offMine = feed.subscribe((ev) => (ev === "history" ? all() : text()));
    return () => {
      offOther();
      offMine();
      rebaseRef.current = null;
      if (chartRef.current === chart) chart.removeSeries(line);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, compareFeed, compareLabel, feed]);

  /* ----- picking a bar: where a replay starts ---------------------------- */

  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  useEffect(() => {
    const pane = paneRef.current;
    const plot = containerRef.current;
    if (!pane || !plot || !ready || !picking) return;
    pane.classList.add("picking");
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const x = e.clientX - plot.getBoundingClientRect().left;
      const time = ready.chart.timeScale().coordinateToTime(x);
      if (typeof time !== "number") return;
      e.preventDefault();
      e.stopPropagation();
      onPickRef.current?.(time);
    };
    pane.addEventListener("pointerdown", onDown, true);
    return () => {
      pane.classList.remove("picking");
      pane.removeEventListener("pointerdown", onDown, true);
    };
  }, [ready, picking]);

  /* ----- studies: the terminal's indicators, drawn by the chat ---------- */

  const studiesKey = JSON.stringify(studies);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const t = readChartTheme();
    const list = JSON.parse(studiesKey) as Study[];
    const oscs = list.filter((st) => isOscillator(st.type));

    // Stack oscillators in bands under the candles: candles, then volume, then one band each.
    const oscTotal = oscs.length * OSC_BAND;
    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 + oscTotal } });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8 - oscTotal, bottom: oscTotal } });

    type Made = { study: Study; series: ISeriesApi<"Line" | "Histogram">[]; refs: IPriceLine[] };
    const made: Made[] = list.map((study, i) => {
      const color = STUDY_COLORS[i % STUDY_COLORS.length]!;
      const osc = isOscillator(study.type);
      const band = oscs.indexOf(study);
      const scaleId = osc ? `osc-${band}` : "right";
      const { lines: shape, refs } = computeStudy(study, []);
      const series = shape.map((ln) => {
        if (ln.style === "histogram") {
          return chart.addHistogramSeries({ priceScaleId: scaleId, priceLineVisible: false, lastValueVisible: false });
        }
        return chart.addLineSeries({
          priceScaleId: scaleId,
          color: study.type === "macd" && ln.key === "signal" ? t.down : study.type === "macd" ? t.accent : color,
          lineWidth: 1,
          lineStyle: study.type === "bollinger" && ln.key === "basis" ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: !osc || ln.key !== "signal",
          crosshairMarkerVisible: false,
        });
      });
      if (osc) {
        const top = 1 - oscTotal + band * OSC_BAND + 0.02;
        chart.priceScale(scaleId).applyOptions({ scaleMargins: { top, bottom: Math.max(0, 1 - top - OSC_BAND + 0.03) } });
      }
      const refLines = refs.map((price) =>
        series[series.length - 1]!.createPriceLine({
          price,
          color: t.textLow,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: "",
        }),
      );
      return { study, series, refs: refLines };
    });

    function draw() {
      const theme = readChartTheme();
      for (const m of made) {
        const { lines: computed } = computeStudy(m.study, feed.candles);
        computed.forEach((ln, i) => {
          const s = m.series[i];
          if (!s) return;
          if (ln.style === "histogram") {
            s.setData(
              ln.points.map((pt) => ({ time: ts(pt.time), value: pt.value, color: pt.value >= 0 ? theme.upMuted : theme.downMuted })),
            );
          } else {
            s.setData(ln.points.map((pt) => ({ time: ts(pt.time), value: pt.value })));
          }
        });
      }
    }
    draw();
    // Recompute on new history at once, and on live ticks at most once a second.
    let pending: ReturnType<typeof setTimeout> | null = null;
    const unsub = feed.subscribe((event) => {
      if (event === "history") return draw();
      if (!pending) pending = setTimeout(() => ((pending = null), draw()), 1000);
    });
    return () => {
      unsub();
      if (pending) clearTimeout(pending);
      // The chart effect's cleanup runs first on unmount and has already removed the
      // chart (and its "vol" scale with it): touching it now would throw.
      if (chartRef.current !== chart) return;
      for (const m of made) for (const s of m.series) chart.removeSeries(s);
      chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    };
  }, [studiesKey, feed]);

  return (
    <div ref={paneRef} className="chart-pane">
      <div ref={containerRef} className="chart-canvas" />
      <div ref={legendRef} className="chart-legend">
        <span className="chart-symbol">{label ?? symbol}</span>
        <MoodBadge feed={feed} />
        {compare && (
          <span className="chart-compare" style={{ color: COMPARE_COLOR }} title={`${compare.label} is scaled to meet ${symbol} at the dot, so both lines show % change from the same bar.`}>
            <span ref={compareTextRef}>vs {compare.label}</span>{" "}
            <button type="button" className="link" onClick={() => rebaseRef.current?.()} title="Start the comparison from the left edge of the view">
              restart here
            </button>
          </span>
        )}
        <LegendCell label="O" cell="o" />
        <LegendCell label="H" cell="h" />
        <LegendCell label="L" cell="l" />
        <LegendCell label="C" cell="c" />
        <LegendCell label="Vol" cell="v" />
        <span data-cell="chg" />
      </div>
      <div ref={countdownRef} className="chart-countdown" />
      {ready && (
        <DrawingLayer chart={ready.chart} series={ready.series} chartKey={chartKey} feed={feed} container={containerRef} active={active} />
      )}
    </div>
  );
}

function LegendCell({ label, cell }: { label: string; cell: string }) {
  return (
    <span>
      <span className="chart-legend-label">{label}</span> <span data-cell={cell} />
    </span>
  );
}

function findCandle(candles: Candle[], time: number): Candle | null {
  // binary search: candles are ascending by time
  let lo = 0;
  let hi = candles.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = candles[mid]!;
    if (c.time === time) return c;
    if (c.time < time) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}
