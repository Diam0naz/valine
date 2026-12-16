"use client";

// Ported from attention-fi app/trading_terminal/src/components/chart/ChartPane.tsx.
// Kept: the lightweight-charts 4.2 setup, candle + volume series, history/live
// updates, left-edge backfill, OHLCV legend and bar-close countdown.
// Dropped: chart types, indicators, drawings, multi-pane sync and order lines.

import {
  ColorType,
  createChart,
  CrosshairMode,
  LineStyle,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type LogicalRange,
  type MouseEventParams,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef } from "react";
import type { CandleFeed } from "@/lib/chart/feed";
import { fmtCompact, fmtCountdown, fmtPercent, fmtPrice } from "@/lib/chart/format";
import { readChartTheme, type ChartTheme } from "@/lib/chart/theme";
import type { Candle } from "@/lib/chart/types";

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
  tone: "up" | "down" | "accent";
  title: string;
  dotted?: boolean;
}

export function ChartPane({ feed, symbol, lines = [] }: { feed: CandleFeed; symbol: string; lines?: ChartLine[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const countdownRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);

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
      timeScale: { borderColor: t.border, timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 7 },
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
    return () => {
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
      if (!last) {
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
    const made: IPriceLine[] = (JSON.parse(linesKey) as ChartLine[]).map((l) =>
      series.createPriceLine({
        price: l.price,
        color: l.tone === "up" ? t.up : l.tone === "down" ? t.down : t.accent,
        lineWidth: 1,
        lineStyle: l.dotted ? LineStyle.SparseDotted : LineStyle.Dashed,
        axisLabelVisible: true,
        title: l.title,
      }),
    );
    return () => {
      for (const l of made) series.removePriceLine(l);
    };
  }, [linesKey]);

  return (
    <div className="chart-pane">
      <div ref={containerRef} className="chart-canvas" />
      <div ref={legendRef} className="chart-legend">
        <span className="chart-symbol">{symbol}</span>
        <LegendCell label="O" cell="o" />
        <LegendCell label="H" cell="h" />
        <LegendCell label="L" cell="l" />
        <LegendCell label="C" cell="c" />
        <LegendCell label="Vol" cell="v" />
        <span data-cell="chg" />
      </div>
      <div ref={countdownRef} className="chart-countdown" />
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
