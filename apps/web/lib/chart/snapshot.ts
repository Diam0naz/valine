"use client";

import type { IChartApi } from "lightweight-charts";

// Lets the chat attach a picture of the active chart. Each ChartPane registers its chart under
// its own .chart-pane element; snapshotActive() finds the active cell's pane and composites the
// chart with the drawing canvas over it, on the theme background (the chart's own is transparent).
const charts = new WeakMap<Element, IChartApi>();

export function registerChart(pane: Element, chart: IChartApi): () => void {
  charts.set(pane, chart);
  return () => charts.delete(pane);
}

export function snapshotActive(maxSide = 1600): { mimeType: "image/jpeg"; data: string; preview: string } | null {
  return snapshotOf(document.querySelector(".chart-cell.active .chart-pane") ?? document.querySelector(".chart-pane"), maxSide);
}

/** A picture of one pane by its index in the grid (the chat's show_chart), or null when it isn't on screen. */
export function snapshotPane(index: number, maxSide = 1200): { mimeType: "image/jpeg"; data: string; preview: string } | null {
  return snapshotOf(document.querySelectorAll(".chart-cell")[index]?.querySelector(".chart-pane") ?? null, maxSide);
}

function snapshotOf(pane: Element | null, maxSide: number): { mimeType: "image/jpeg"; data: string; preview: string } | null {
  const chart = pane && charts.get(pane);
  if (!pane || !chart) return null;
  const shot = chart.takeScreenshot();
  const scale = Math.min(1, maxSide / Math.max(shot.width, shot.height));
  const out = document.createElement("canvas");
  out.width = Math.round(shot.width * scale);
  out.height = Math.round(shot.height * scale);
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor || "#0b0b0c";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(shot, 0, 0, out.width, out.height);
  const drawings = pane.querySelector<HTMLCanvasElement>("canvas.draw-canvas");
  if (drawings && drawings.width > 0) ctx.drawImage(drawings, 0, 0, out.width, out.height);
  const legend = pane.querySelector(".chart-legend .chart-symbol")?.textContent;
  if (legend) {
    ctx.font = `${Math.round(13 * scale * (window.devicePixelRatio || 1))}px ui-monospace, monospace`;
    ctx.fillStyle = "#e8e6e3";
    ctx.fillText(legend, 10, 20 * scale * (window.devicePixelRatio || 1));
  }
  const preview = out.toDataURL("image/jpeg", 0.85);
  return { mimeType: "image/jpeg", data: preview.slice(preview.indexOf(",") + 1), preview };
}
