// The chart's viewport (added 31 Dec, Josh's ask): slower wheel scrolling and zooming than
// lightweight-charts' own, a hard stop at the oldest bar so no blank space opens on the left, and a
// limited stretch of empty space to the right of the latest bar, enough to draw or plan levels ahead.
//
// The library's own wheel handling is turned off (WHEEL_OFF) and ChartPane's wheel listener drives
// the time scale through these pure functions instead. Ranges are logical: bar i sits at i.

import type { IChartApi } from "lightweight-charts";

export interface Range {
  from: number;
  to: number;
}

export const VIEW = {
  /** never zoom in tighter than this many bars */
  minBars: 10,
  /** empty space allowed right of the latest bar: this share of the visible width… */
  rightRoom: 0.3,
  /** …and at least this many bars */
  minRightBars: 8,
  /** a bar's left half: the oldest bar shows whole */
  minFrom: -0.5,
  /** zoom per wheel notch (100 px of delta), and the most one event may move */
  zoomPerNotch: 0.05,
  maxZoomStep: 0.08,
  /** horizontal pan per pixel of wheel delta, in screen pixels (the library uses 0.8) */
  panSpeed: 0.35,
} as const;

/** A wheel event's movement in pixels, whatever unit the browser reported it in. */
export function wheelPixels(e: { deltaX: number; deltaY: number; deltaMode: number }, pageHeight = 800): { dx: number; dy: number } {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageHeight : 1;
  return { dx: e.deltaX * k, dy: e.deltaY * k };
}

/**
 * Keeps a view inside the data: never left of the oldest bar, never further right of the latest bar
 * than the allowed room, never tighter than `minBars`. When zoomed out past everything, it shows all
 * bars plus the room. `bars` is the number of bars loaded.
 */
export function clampRange(r: Range, bars: number): Range {
  if (bars < 1) return r;
  const last = bars - 1;
  let w = Math.max(VIEW.minBars, r.to - r.from);
  // widest view: from the oldest bar to the latest plus its share of room
  const widest = Math.max(VIEW.minBars, (last - VIEW.minFrom) / (1 - VIEW.rightRoom), last - VIEW.minFrom + VIEW.minRightBars);
  w = Math.min(w, widest);
  const room = Math.max(VIEW.minRightBars, w * VIEW.rightRoom);
  const maxTo = last + room;
  let from = r.from;
  let to = from + w;
  if (to > maxTo) {
    to = maxTo;
    from = to - w;
  }
  if (from < VIEW.minFrom) {
    from = VIEW.minFrom;
    to = from + w;
  }
  return { from, to };
}

/** Zoom around `anchor` (the logical index under the pointer). Positive `dy` zooms out, as the library does. */
export function zoomRange(r: Range, anchor: number, dy: number, bars: number): Range {
  const step = Math.max(-VIEW.maxZoomStep, Math.min(VIEW.maxZoomStep, (dy / 100) * VIEW.zoomPerNotch));
  const f = 1 + step;
  const a = Number.isFinite(anchor) ? Math.max(r.from, Math.min(r.to, anchor)) : r.to;
  return clampRange({ from: a - (a - r.from) * f, to: a + (r.to - a) * f }, bars);
}

/** Pan by `dx` pixels of wheel movement; `pxPerBar` is the current bar width on screen. Positive moves later. */
export function panRange(r: Range, dx: number, pxPerBar: number, bars: number): Range {
  if (!(pxPerBar > 0)) return r;
  const shift = (dx * VIEW.panSpeed) / pxPerBar;
  return clampRange({ from: r.from + shift, to: r.to + shift }, bars);
}

/** True when two ranges differ by more than a rounding error. */
export const moved = (a: Range, b: Range) => Math.abs(a.from - b.from) > 1e-3 || Math.abs(a.to - b.to) > 1e-3;

/* ----- interaction switches ------------------------------------------------ */

/** Drag, touch and axis gestures stay with the library; the wheel is ours. */
export const SCROLL_ON = { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false } as const;
export const SCALE_ON = { mouseWheel: false, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true } as const;

const locked = new WeakMap<IChartApi, boolean>();

/** Turns panning and zooming on or off (a drawing tool or a dragged line owns the pointer while off). */
export function setInteractive(chart: IChartApi, on: boolean): void {
  locked.set(chart, !on);
  chart.applyOptions({ handleScroll: on ? SCROLL_ON : false, handleScale: on ? SCALE_ON : false });
}

export const isInteractive = (chart: IChartApi) => !locked.get(chart);
