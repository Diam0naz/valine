// Ported from attention-fi app/trading_terminal/src/components/chart/drawingGeometry.ts, with a
// freehand pen added and fib extension dropped.
import type { Drawing, DrawingPoint } from "@/lib/terminal/model";

export interface Pt {
  x: number;
  y: number;
}

export interface CoordSpace {
  timeToX: (time: number) => number | null;
  priceToY: (price: number) => number | null;
  /** snap: round to the nearest bar (anchors); off for freehand strokes */
  xToTime: (x: number, snap?: boolean) => number | null;
  yToPrice: (y: number) => number | null;
  /** plot area, without the axes */
  width: number;
  height: number;
}

export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

export function toPt(space: CoordSpace, p: DrawingPoint): Pt | null {
  const x = space.timeToX(p.time);
  const y = space.priceToY(p.price);
  if (x === null || y === null) return null;
  return { x, y };
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** extend a→b beyond b until it leaves the plot */
export function extendRay(a: Pt, b: Pt, width: number, height: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return b;
  let t = Infinity;
  if (dx > 0) t = Math.min(t, (width - a.x) / dx);
  else if (dx < 0) t = Math.min(t, -a.x / dx);
  if (dy > 0) t = Math.min(t, (height - a.y) / dy);
  else if (dy < 0) t = Math.min(t, -a.y / dy);
  if (!Number.isFinite(t)) return b;
  return { x: a.x + dx * t, y: a.y + dy * t };
}

export type HitRegion = { kind: "body" } | { kind: "handle"; index: number };
export interface Hit {
  drawing: Drawing;
  region: HitRegion;
}

const HANDLE_RADIUS = 5;

/** Topmost drawing under p. Handles win over bodies; pens have no handles. */
export function hitTest(space: CoordSpace, drawings: Drawing[], p: Pt, tolerance = 6): Hit | null {
  for (let i = drawings.length - 1; i >= 0; i--) {
    const d = drawings[i]!;
    const pts = d.points.map((dp) => toPt(space, dp));
    if (d.tool !== "pen") {
      for (let h = 0; h < pts.length; h++) {
        const hp = pts[h];
        if (hp && Math.hypot(p.x - hp.x, p.y - hp.y) <= HANDLE_RADIUS + 3) {
          return { drawing: d, region: { kind: "handle", index: h } };
        }
      }
    }
    if (hitBody(space, d, pts, p, tolerance)) return { drawing: d, region: { kind: "body" } };
  }
  return null;
}

/** Every drawing within `radius` of p: what one eraser dab removes. */
export function hitAll(space: CoordSpace, drawings: Drawing[], p: Pt, radius: number): Drawing[] {
  return drawings.filter((d) => hitBody(space, d, d.points.map((dp) => toPt(space, dp)), p, radius));
}

function hitBody(space: CoordSpace, d: Drawing, pts: (Pt | null)[], p: Pt, tol: number): boolean {
  const [a, b] = pts;
  switch (d.tool) {
    case "hline":
      return !!a && Math.abs(p.y - a.y) <= tol;
    case "vline":
      return !!a && Math.abs(p.x - a.x) <= tol;
    case "trendline":
    case "measure":
      return !!a && !!b && distToSegment(p, a, b) <= tol;
    case "ray":
      return !!a && !!b && distToSegment(p, a, extendRay(a, b, space.width, space.height)) <= tol;
    case "rect": {
      if (!a || !b) return false;
      return (
        p.x >= Math.min(a.x, b.x) - tol &&
        p.x <= Math.max(a.x, b.x) + tol &&
        p.y >= Math.min(a.y, b.y) - tol &&
        p.y <= Math.max(a.y, b.y) + tol
      );
    }
    case "fib": {
      if (!a || !b) return false;
      const x0 = Math.min(a.x, b.x);
      const x1 = Math.max(a.x, b.x);
      if (p.x < x0 - tol || p.x > x1 + tol) return false;
      if (FIB_LEVELS.some((level) => Math.abs(p.y - (a.y + (b.y - a.y) * level)) <= tol)) return true;
      return distToSegment(p, a, b) <= tol;
    }
    case "text": {
      if (!a) return false;
      const w = Math.max(40, (d.text?.length ?? 0) * 7);
      return p.x >= a.x - 4 && p.x <= a.x + w && p.y >= a.y - 14 && p.y <= a.y + 6;
    }
    case "pen": {
      for (let i = 1; i < pts.length; i++) {
        const s = pts[i - 1];
        const e = pts[i];
        if (s && e && distToSegment(p, s, e) <= tol) return true;
      }
      return pts.length === 1 && !!pts[0] && Math.hypot(p.x - pts[0].x, p.y - pts[0].y) <= tol;
    }
  }
}
