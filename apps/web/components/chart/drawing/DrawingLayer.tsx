"use client";

// Ported from attention-fi app/trading_terminal/src/components/chart/DrawingLayer.tsx. Added: a
// freehand pen, a drag eraser, drag-to-draw for two-point tools, authorship (the agent's drawings
// carry an AI tag), and keyboard undo/redo/delete for the active pane.

import type { IChartApi, ISeriesApi, Logical } from "lightweight-charts";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { CandleFeed } from "@/lib/chart/feed";
import { fmtCountdown, fmtPercent, fmtPrice } from "@/lib/chart/format";
import {
  MAX_PEN_POINTS,
  newDrawingId,
  POINTS_REQUIRED,
  USER_COLOR,
  type Dash,
  type Drawing,
  type DrawingPoint,
} from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { parsePlan } from "@/lib/pulse/plans";
import { usePulse } from "@/lib/pulse/store";
import { extendRay, FIB_LEVELS, hitAll, hitTest, toPt, type CoordSpace, type Pt } from "./geometry";

const EMPTY: Drawing[] = [];
const ERASER_RADIUS = 10;
export const SWATCHES = ["#e8e8e8", "#ffaf41", "#4cc38a", "#ef5f67", "#7aa2f7", "#c678dd"];

interface Draft {
  points: DrawingPoint[];
  preview: DrawingPoint | null;
  downAt: Pt | null;
}
interface Drag {
  id: string;
  handle: number | null;
  origin: Pt;
  originPoints: DrawingPoint[];
  moved: boolean;
}

export function DrawingLayer({
  chart,
  series,
  chartKey,
  feed,
  container,
  active,
}: {
  chart: IChartApi;
  series: ISeriesApi<"Candlestick">;
  chartKey: string;
  feed: CandleFeed;
  container: RefObject<HTMLDivElement | null>;
  /** only the active pane takes keyboard shortcuts and drawing input */
  active: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawings = useTerminal((s) => s.drawings[chartKey] ?? EMPTY);
  const tool = useTerminal((s) => s.tool);
  const selectedId = useTerminal((s) => s.selectedId);
  const draftRef = useRef<Draft | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const penRef = useRef<Drawing | null>(null);
  const erasingRef = useRef(false);
  const eraserAt = useRef<Pt | null>(null);
  const rafRef = useRef(0);
  const [textEditId, setTextEditId] = useState<string | null>(null);

  /* ----- coordinate space ------------------------------------------------ */

  const makeSpace = useCallback((): CoordSpace | null => {
    const el = container.current;
    const first = feed.candles[0];
    if (!el || !first) return null;
    const bar = feed.barSeconds;
    return {
      width: el.clientWidth - chart.priceScale("right").width(),
      height: el.clientHeight - chart.timeScale().height(),
      timeToX: (time) => chart.timeScale().logicalToCoordinate(((time - first.time) / bar) as Logical),
      xToTime: (x, snap = true) => {
        const logical = chart.timeScale().coordinateToLogical(x);
        if (logical === null) return null;
        return first.time + (snap ? Math.round(logical as number) : (logical as number)) * bar;
      },
      priceToY: (price) => series.priceToCoordinate(price),
      yToPrice: (y) => series.coordinateToPrice(y),
    };
  }, [chart, series, feed, container]);

  /* ----- painting -------------------------------------------------------- */

  const paintRef = useRef<() => void>(() => {});
  paintRef.current = paint;
  const scheduleDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      paintRef.current();
    });
  }, []);

  function paint() {
    const canvas = canvasRef.current;
    const el = container.current;
    if (!canvas || !el) return;
    const dpr = window.devicePixelRatio || 1;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const space = makeSpace();
    if (!space) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, space.width, space.height);
    ctx.clip();
    const state = useTerminal.getState();
    for (const d of state.drawings[chartKey] ?? EMPTY) renderDrawing(ctx, space, d, d.id === state.selectedId, feed.barSeconds);
    const draft = draftRef.current;
    const t = state.tool;
    if (draft && draft.points.length > 0 && t && t !== "pen" && t !== "eraser") {
      const pts = draft.preview && draft.points.length < POINTS_REQUIRED[t] ? [...draft.points, draft.preview] : draft.points;
      renderDrawing(ctx, space, { id: "draft", tool: t, points: pts, color: USER_COLOR, width: 1, dash: "solid", author: "you" }, true, feed.barSeconds);
    }
    if (penRef.current) renderDrawing(ctx, space, penRef.current, false, feed.barSeconds);
    if (t === "eraser" && eraserAt.current && active) {
      ctx.beginPath();
      ctx.arc(eraserAt.current.x, eraserAt.current.y, ERASER_RADIUS, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.6)";
      ctx.setLineDash([2, 2]);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  useEffect(() => {
    scheduleDraw();
  }, [drawings, selectedId, tool, chart, series, scheduleDraw]);

  useEffect(() => {
    const onRange = () => scheduleDraw();
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    const unsubFeed = feed.subscribe(() => scheduleDraw());
    const ro = new ResizeObserver(() => scheduleDraw());
    if (container.current) ro.observe(container.current);
    return () => {
      // The chart may already be gone (its effect cleans up first on unmount).
      try {
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      } catch {
        /* chart removed */
      }
      unsubFeed();
      ro.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [chart, feed, scheduleDraw, container]);

  /* ----- pointer interaction --------------------------------------------- */

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const store = () => useTerminal.getState();
    /** Stop the chart panning while a drawing is being made or moved. */
    const lockChart = (on: boolean) => {
      try {
        chart.applyOptions({ handleScroll: !on, handleScale: !on });
      } catch {
        /* chart removed */
      }
    };
    const local = (e: PointerEvent | MouseEvent): Pt => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const toPoint = (space: CoordSpace, p: Pt, snap = true): DrawingPoint | null => {
      const time = space.xToTime(p.x, snap);
      const price = space.yToPrice(p.y);
      return time === null || price === null ? null : { time, price: price as number };
    };
    const list = () => store().drawings[chartKey] ?? EMPTY;
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const commitAnchor = (space: CoordSpace, p: Pt) => {
      const s = store();
      const t = s.tool;
      const draft = draftRef.current;
      if (!t || t === "pen" || t === "eraser" || !draft) return;
      const dp = toPoint(space, p);
      if (!dp) return;
      draft.points.push(dp);
      if (draft.points.length >= POINTS_REQUIRED[t]) {
        const id = newDrawingId("u");
        s.addDrawing(chartKey, {
          id,
          tool: t,
          points: draft.points,
          color: USER_COLOR,
          width: 1,
          dash: t === "hline" ? "dashed" : "solid",
          author: "you",
          ...(t === "text" ? { text: "" } : {}),
        });
        draftRef.current = store().tool ? { points: [], preview: null, downAt: null } : null;
        if (t === "text") setTextEditId(id);
      }
    };
    const eraseAt = (space: CoordSpace, p: Pt) => {
      const hits = hitAll(space, list(), p, ERASER_RADIUS);
      if (hits.length === 0) return;
      const ids = new Set(hits.map((d) => d.id));
      // History was checkpointed when the stroke started: one undo restores the whole stroke.
      useTerminal.setState((s) => ({
        drawings: { ...s.drawings, [chartKey]: (s.drawings[chartKey] ?? []).filter((d) => !ids.has(d.id)) },
        selectedId: s.selectedId && ids.has(s.selectedId) ? null : s.selectedId,
      }));
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !active) return;
      const space = makeSpace();
      if (!space) return;
      const p = local(e);
      if (p.x > space.width || p.y > space.height) return; // on an axis
      const s = store();
      const t = s.tool;

      if (t === "eraser") {
        swallow(e);
        s.checkpoint(chartKey);
        erasingRef.current = true;
        el.setPointerCapture(e.pointerId);
        eraseAt(space, p);
        return;
      }
      if (t === "pen") {
        swallow(e);
        const dp = toPoint(space, p, false);
        if (!dp) return;
        penRef.current = { id: newDrawingId("u"), tool: "pen", points: [dp], color: USER_COLOR, width: 2, dash: "solid", author: "you" };
        el.setPointerCapture(e.pointerId);
        scheduleDraw();
        return;
      }
      if (t) {
        swallow(e);
        draftRef.current ??= { points: [], preview: null, downAt: null };
        draftRef.current.downAt = p;
        commitAnchor(space, p);
        el.setPointerCapture(e.pointerId);
        scheduleDraw();
        return;
      }

      const hit = hitTest(space, list(), p);
      if (hit) {
        swallow(e);
        s.select(hit.drawing.id);
        lockChart(true);
        dragRef.current = {
          id: hit.drawing.id,
          handle: hit.region.kind === "handle" ? hit.region.index : null,
          origin: p,
          originPoints: hit.drawing.points.map((pt) => ({ ...pt })),
          moved: false,
        };
        el.setPointerCapture(e.pointerId);
      } else if (s.selectedId) {
        s.select(null);
      }
    };

    const onMove = (e: PointerEvent) => {
      const space = makeSpace();
      if (!space) return;
      const p = local(e);
      const s = store();

      if (s.tool === "eraser") {
        eraserAt.current = p;
        el.style.cursor = "none";
        if (erasingRef.current) {
          swallow(e);
          eraseAt(space, p);
        }
        scheduleDraw();
        return;
      }
      if (penRef.current) {
        swallow(e);
        const pts = penRef.current.points;
        const last = toPt(space, pts[pts.length - 1]!);
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < 2) return;
        const dp = toPoint(space, p, false);
        if (dp && pts.length < MAX_PEN_POINTS) pts.push(dp);
        scheduleDraw();
        return;
      }
      const drag = dragRef.current;
      if (drag) {
        swallow(e);
        if (!drag.moved) {
          s.checkpoint(chartKey);
          drag.moved = true;
        }
        if (drag.handle === null) {
          const anchor = drag.originPoints[0]!;
          const anchorPt = toPt(space, anchor);
          if (!anchorPt) return;
          const moved = toPoint(space, { x: anchorPt.x + p.x - drag.origin.x, y: anchorPt.y + p.y - drag.origin.y }, false);
          if (!moved) return;
          const dTime = moved.time - anchor.time;
          const dPrice = moved.price - anchor.price;
          s.updateDrawing(chartKey, drag.id, { points: drag.originPoints.map((pt) => ({ time: pt.time + dTime, price: pt.price + dPrice })) }, false);
        } else {
          const dp = toPoint(space, p);
          if (!dp) return;
          const points = drag.originPoints.map((pt) => ({ ...pt }));
          points[Math.min(drag.handle, points.length - 1)] = dp;
          s.updateDrawing(chartKey, drag.id, { points }, false);
        }
        return;
      }
      const draft = draftRef.current;
      if (draft && s.tool) {
        draft.preview = toPoint(space, p);
        scheduleDraw();
        el.style.cursor = "crosshair";
        return;
      }
      if (s.tool) {
        el.style.cursor = "crosshair";
        return;
      }
      const hit = hitTest(space, list(), p);
      el.style.cursor = hit ? (hit.region.kind === "handle" ? "grab" : "move") : "";
    };

    const onUp = (e: PointerEvent) => {
      const release = () => el.hasPointerCapture(e.pointerId) && el.releasePointerCapture(e.pointerId);
      if (erasingRef.current) {
        erasingRef.current = false;
        release();
        return;
      }
      if (penRef.current) {
        const stroke = penRef.current;
        penRef.current = null;
        release();
        if (stroke.points.length >= 2) store().addDrawing(chartKey, stroke);
        scheduleDraw();
        return;
      }
      if (dragRef.current) {
        e.stopPropagation();
        dragRef.current = null;
        if (!store().tool) lockChart(false);
        release();
        return;
      }
      // Drag-to-draw: press, drag, release places the second anchor of a two-point tool.
      const draft = draftRef.current;
      const t = store().tool;
      if (draft?.downAt && t && t !== "pen" && t !== "eraser" && draft.points.length === 1 && POINTS_REQUIRED[t] === 2) {
        const p = local(e);
        const space = makeSpace();
        if (space && Math.hypot(p.x - draft.downAt.x, p.y - draft.downAt.y) > 6) commitAnchor(space, p);
      }
      if (draft) draft.downAt = null;
      release();
      scheduleDraw();
    };

    const onLeave = () => {
      eraserAt.current = null;
      scheduleDraw();
    };

    const onDblClick = (e: MouseEvent) => {
      const space = makeSpace();
      if (!space) return;
      const hit = hitTest(space, list(), local(e));
      if (hit && (hit.drawing.tool === "text" || hit.drawing.author === "you")) {
        e.preventDefault();
        e.stopPropagation();
        setTextEditId(hit.drawing.id);
      }
    };

    el.addEventListener("pointerdown", onDown, true);
    el.addEventListener("pointermove", onMove, true);
    el.addEventListener("pointerup", onUp, true);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("dblclick", onDblClick, true);
    return () => {
      el.removeEventListener("pointerdown", onDown, true);
      el.removeEventListener("pointermove", onMove, true);
      el.removeEventListener("pointerup", onUp, true);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("dblclick", onDblClick, true);
      el.style.cursor = "";
    };
  }, [container, makeSpace, chartKey, scheduleDraw, active, chart]);

  /* a drawing tool owns the pointer: no panning or zooming while it is on */
  useEffect(() => {
    const on = active && !!tool;
    try {
      chart.applyOptions({ handleScroll: !on, handleScale: !on });
    } catch {
      /* chart removed */
    }
  }, [tool, active, chart]);

  /* ----- keyboard: only the active pane ---------------------------------- */

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const s = useTerminal.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "Escape") {
        draftRef.current = null;
        penRef.current = null;
        if (s.tool) s.setTool(null);
        else s.select(null);
        scheduleDraw();
      } else if ((e.key === "Delete" || e.key === "Backspace") && s.selectedId) {
        e.preventDefault();
        s.removeDrawings(chartKey, [s.selectedId]);
      } else if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) s.redo(chartKey);
        else s.undo(chartKey);
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        s.redo(chartKey);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, chartKey, scheduleDraw]);

  /* reset an unfinished drawing when the tool changes */
  useEffect(() => {
    draftRef.current = tool && tool !== "pen" && tool !== "eraser" ? { points: [], preview: null, downAt: null } : null;
    if (tool !== "eraser") eraserAt.current = null;
    scheduleDraw();
  }, [tool, scheduleDraw]);

  /* ----- selected drawing: style bar, text editing ------------------------ */

  const selected = drawings.find((d) => d.id === selectedId) ?? null;
  const update = useTerminal((s) => s.updateDrawing);
  const remove = useTerminal((s) => s.removeDrawings);
  const editing = drawings.find((d) => d.id === textEditId) ?? null;
  const editingPos = (() => {
    if (!editing) return null;
    const space = makeSpace();
    return space ? toPt(space, editing.points[0]!) : null;
  })();
  const finishText = (value: string) => {
    if (!editing) return;
    const v = value.trim();
    if (v) update(chartKey, editing.id, { text: v });
    else if (editing.tool === "text") remove(chartKey, [editing.id]);
    else update(chartKey, editing.id, { text: undefined });
    setTextEditId(null);
  };

  return (
    <>
      <canvas ref={canvasRef} className="draw-canvas" />
      {selected && !editing && active && (
        <div className="draw-stylebar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="label">
            {selected.tool}
            {selected.author === "agent" && <span className="ai-tag">AI</span>}
          </span>
          {SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              className={`swatch${selected.color === c ? " on" : ""}`}
              style={{ background: c }}
              aria-label={`Colour ${c}`}
              onClick={() => update(chartKey, selected.id, { color: c })}
            />
          ))}
          <span className="sep" />
          {[1, 2, 3].map((w) => (
            <button key={w} type="button" className={`mini${selected.width === w ? " on" : ""}`} onClick={() => update(chartKey, selected.id, { width: w })}>
              {w}px
            </button>
          ))}
          {selected.tool !== "pen" &&
            (["solid", "dashed", "dotted"] as Dash[]).map((d) => (
              <button key={d} type="button" className={`mini${selected.dash === d ? " on" : ""}`} onClick={() => update(chartKey, selected.id, { dash: d })}>
                {d === "solid" ? "—" : d === "dashed" ? "– –" : "···"}
              </button>
            ))}
          {selected.tool !== "pen" && (
            <button type="button" className="mini" onClick={() => setTextEditId(selected.id)} title="Label (or double-click the drawing)">
              Label
            </button>
          )}
          {(selected.tool === "hline" || selected.tool === "trendline" || selected.tool === "ray" || selected.tool === "rect") && (
            <AlertButton chartKey={chartKey} drawingId={selected.id} />
          )}
          <span className="sep" />
          <button type="button" className="mini danger" onClick={() => remove(chartKey, [selected.id])} title="Delete (Del)">
            Delete
          </button>
        </div>
      )}
      {editing && editingPos && (
        <input
          autoFocus
          className="draw-text-input"
          defaultValue={editing.text ?? ""}
          maxLength={40}
          placeholder={editing.tool === "text" ? "Note…" : "Label…"}
          style={{ left: editingPos.x, top: editingPos.y - 12 }}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") finishText((e.target as HTMLInputElement).value);
            else if (e.key === "Escape") finishText(editing.text ?? "");
          }}
          onBlur={(e) => finishText(e.target.value)}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------------------- */
/* rendering                                                                  */
/* ------------------------------------------------------------------------- */

const MONO = '10px "Geist Mono", ui-monospace, monospace';

function dashPattern(dash: Dash): number[] {
  if (dash === "dashed") return [6, 4];
  if (dash === "dotted") return [2, 3];
  return [];
}

function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/** Small label with a dark backing so it reads over candles. */
function tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, ai: boolean) {
  ctx.font = MONO;
  const label = ai ? `AI · ${text}` : text;
  const w = ctx.measureText(label).width + 8;
  ctx.fillStyle = "rgba(11,11,11,0.78)";
  ctx.fillRect(x, y - 11, w, 14);
  ctx.fillStyle = color;
  ctx.fillText(label, x + 4, y);
}

function renderDrawing(ctx: CanvasRenderingContext2D, space: CoordSpace, d: Drawing, selected: boolean, barSeconds: number) {
  const pts = d.points.map((p) => toPt(space, p));
  const ai = d.author === "agent";
  ctx.strokeStyle = d.color;
  ctx.lineWidth = d.width;
  ctx.setLineDash(dashPattern(d.dash));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const [a, b] = pts;
  const label = d.text ?? "";

  switch (d.tool) {
    case "trendline":
      if (a && b) {
        line(ctx, a, b);
        if (label || ai) tag(ctx, label || "trend", Math.min(a.x, b.x) + 4, Math.min(a.y, b.y) - 4, d.color, ai);
      }
      break;
    case "ray":
      if (a && b) {
        line(ctx, a, extendRay(a, b, space.width, space.height));
        if (label || ai) tag(ctx, label || "ray", a.x + 4, a.y - 6, d.color, ai);
      }
      break;
    case "hline":
      if (a) {
        line(ctx, { x: 0, y: a.y }, { x: space.width, y: a.y });
        tag(ctx, `${label ? `${label}  ` : ""}${fmtPrice(d.points[0]!.price)}`, 6, a.y - 3, d.color, ai);
      }
      break;
    case "vline":
      if (a) {
        line(ctx, { x: a.x, y: 0 }, { x: a.x, y: space.height });
        if (label || ai) tag(ctx, label || "event", a.x + 4, 16, d.color, ai);
      }
      break;
    case "rect":
      if (a && b) {
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        const w = Math.abs(b.x - a.x);
        const h = Math.abs(b.y - a.y);
        ctx.fillStyle = withAlpha(d.color, 0.1);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        if (label || ai) tag(ctx, label || "zone", x + 4, y + 14, d.color, ai);
      }
      break;
    case "fib":
      if (a && b) {
        const x0 = Math.min(a.x, b.x);
        const x1 = Math.max(a.x, b.x);
        const p0 = d.points[0]!.price;
        const p1 = d.points[1]!.price;
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.globalAlpha = 0.5;
        line(ctx, a, b);
        ctx.restore();
        ctx.font = MONO;
        FIB_LEVELS.forEach((level, i) => {
          const price = p0 + (p1 - p0) * level;
          const y = space.priceToY(price);
          if (y === null) return;
          if (i > 0) {
            const py = space.priceToY(p0 + (p1 - p0) * FIB_LEVELS[i - 1]!);
            if (py !== null) {
              ctx.fillStyle = withAlpha(d.color, 0.05);
              ctx.fillRect(x0, Math.min(y, py), x1 - x0, Math.abs(y - py));
            }
          }
          line(ctx, { x: x0, y }, { x: x1, y });
          ctx.fillStyle = d.color;
          ctx.fillText(`${level}  ${fmtPrice(price)}`, x1 + 6, y + 3);
        });
        if (ai || label) tag(ctx, label || "fib", x0 + 4, Math.min(a.y, b.y) - 6, d.color, ai);
      }
      break;
    case "text":
      if (a) {
        ctx.font = '12px "Geist", system-ui, sans-serif';
        const text = label || "…";
        if (ai) {
          tag(ctx, text, a.x, a.y, d.color, true);
        } else {
          ctx.fillStyle = d.color;
          ctx.fillText(text, a.x, a.y);
        }
      }
      break;
    case "measure":
      if (a && b) {
        const p0 = d.points[0]!;
        const p1 = d.points[1]!;
        const up = p1.price >= p0.price;
        const tone = up ? "#4cc38a" : "#ef5f67";
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        ctx.fillStyle = withAlpha(tone, 0.1);
        ctx.strokeStyle = tone;
        ctx.fillRect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        ctx.strokeRect(x, y, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        const dPrice = p1.price - p0.price;
        const pct = p0.price !== 0 ? (dPrice / p0.price) * 100 : 0;
        const bars = Math.round(Math.abs(p1.time - p0.time) / barSeconds);
        const text = `${dPrice >= 0 ? "+" : ""}${fmtPrice(dPrice)}  (${fmtPercent(pct)})  ${bars} bars  ${fmtCountdown(Math.abs(p1.time - p0.time))}`;
        ctx.font = MONO;
        const tw = ctx.measureText(text).width;
        const lx = (a.x + b.x) / 2 - tw / 2 - 5;
        ctx.fillStyle = tone;
        ctx.fillRect(lx, y - 20, tw + 10, 15);
        ctx.fillStyle = "#0b0b0b";
        ctx.fillText(text, lx + 5, y - 9);
      }
      break;
    case "pen": {
      ctx.setLineDash([]);
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        if (!p) continue;
        if (!started) {
          ctx.moveTo(p.x, p.y);
          started = true;
        } else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      break;
    }
  }

  if (selected && d.tool !== "pen") {
    for (const p of pts) {
      if (!p) continue;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#0b0b0b";
      ctx.fill();
      ctx.strokeStyle = d.color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);
}

/** Arm (or disarm) a Pulse plan on this drawing: alert when price crosses it. */
function AlertButton({ chartKey, drawingId }: { chartKey: string; drawingId: string }) {
  const plan = usePulse((s) => s.plans.find((p) => p.firedAt === null && p.trigger.kind === "drawing" && p.trigger.drawingId === drawingId));
  return (
    <button
      type="button"
      className={`mini${plan ? " on" : ""}`}
      title={plan ? "Pulse alerts when price crosses this. Click to disarm." : "Have Pulse alert you when price crosses this"}
      onClick={() => {
        const pulse = usePulse.getState();
        if (plan) return pulse.removePlan(plan.id);
        const p = parsePlan({ symbol: chartKey, drawingId, note: "" }, "you");
        if (!("error" in p)) pulse.addPlans([p]);
      }}
    >
      {plan ? "Alert on" : "Alert"}
    </button>
  );
}
