"use client";

import { useEffect, useRef, useState } from "react";
import { chartKey } from "@/lib/terminal/model";
import { useTerminal, type Tool } from "@/lib/terminal/store";

const TOOLS: { tool: Tool; label: string; key: string; icon: string }[] = [
  { tool: "trendline", label: "Trendline", key: "T", icon: "M3 13 L13 3" },
  { tool: "ray", label: "Ray", key: "R", icon: "M3 13 L13 3 M10 3 H13 V6" },
  { tool: "hline", label: "Horizontal line", key: "H", icon: "M2 8 H14" },
  { tool: "vline", label: "Vertical line", key: "V", icon: "M8 2 V14" },
  { tool: "rect", label: "Zone", key: "Z", icon: "M3 4 H13 V12 H3 Z" },
  { tool: "fib", label: "Fib retracement", key: "F", icon: "M2 3 H14 M2 6.5 H14 M2 9.5 H14 M2 13 H14" },
  { tool: "measure", label: "Measure", key: "M", icon: "M3 13 L13 3 M3 13 H6 M3 13 V10 M13 3 H10 M13 3 V6" },
  { tool: "text", label: "Note", key: "N", icon: "M4 4 H12 M8 4 V13" },
  { tool: "pen", label: "Pen (doodle)", key: "P", icon: "M3 12 C5 6, 7 13, 9 8 S12 5, 13 4" },
  { tool: "eraser", label: "Eraser: drag over drawings", key: "E", icon: "M6 13 L2.5 9.5 L9 3 L13 7 L7 13 Z M5 7 L9 11" },
];

/**
 * Drawing tools for the active pane. Click a tool for one drawing, double-click to keep it on.
 * Alt+letter picks a tool; Esc drops it; Ctrl+Z / Ctrl+Shift+Z undo and redo.
 */
export function DrawRail({ symbol }: { symbol: string }) {
  const tool = useTerminal((s) => s.tool);
  const locked = useTerminal((s) => s.toolLocked);
  const setTool = useTerminal((s) => s.setTool);
  const key = chartKey(symbol);
  const counts = useTerminal((s) => {
    const list = s.drawings[key] ?? [];
    const mine = list.filter((d) => d.author === "you").length;
    return `${mine}:${list.length - mine}`;
  });
  const [mine, agent] = counts.split(":").map(Number) as [number, number];
  const canUndo = useTerminal((s) => s.past.some((h) => h.key === key));
  const canRedo = useTerminal((s) => s.future.some((h) => h.key === key));
  const undo = useTerminal((s) => s.undo);
  const redo = useTerminal((s) => s.redo);
  const clear = useTerminal((s) => s.clearDrawings);
  const [clearOpen, setClearOpen] = useState(false);
  const clearRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (!e.altKey || e.ctrlKey || e.metaKey || (target && /INPUT|TEXTAREA/.test(target.tagName))) return;
      const hit = TOOLS.find((t) => e.code === `Key${t.key}`);
      if (!hit) return;
      e.preventDefault();
      const s = useTerminal.getState();
      s.setTool(s.tool === hit.tool ? null : hit.tool, hit.tool === "pen" || hit.tool === "eraser");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!clearOpen) return;
    const close = (e: PointerEvent) => !clearRef.current?.contains(e.target as Node) && setClearOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [clearOpen]);

  return (
    <div className="draw-rail" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical">
      <button type="button" className={`rail-btn${tool === null ? " on" : ""}`} title="Pointer: select and move drawings (Esc)" onClick={() => setTool(null)}>
        <Icon d="M4 2 L4 13 L7 10 L9.5 14 L11 13 L8.5 9 L12.5 9 Z" fill />
      </button>
      <span className="rail-sep" />
      {TOOLS.map((t) => (
        <button
          key={t.tool}
          type="button"
          className={`rail-btn${tool === t.tool ? " on" : ""}${tool === t.tool && locked ? " locked" : ""}`}
          title={`${t.label} (Alt+${t.key})${t.tool === "pen" || t.tool === "eraser" ? "" : " · double-click to keep it on"}`}
          aria-pressed={tool === t.tool}
          onClick={() => setTool(tool === t.tool ? null : t.tool, t.tool === "pen" || t.tool === "eraser")}
          onDoubleClick={() => setTool(t.tool, true)}
        >
          <Icon d={t.icon} />
        </button>
      ))}
      <span className="rail-sep" />
      <button type="button" className="rail-btn" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => undo(key)}>
        <Icon d="M5 6 H10 A3 3 0 0 1 10 12 H6 M5 6 L7.5 3.5 M5 6 L7.5 8.5" />
      </button>
      <button type="button" className="rail-btn" title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={() => redo(key)}>
        <Icon d="M11 6 H6 A3 3 0 0 0 6 12 H10 M11 6 L8.5 3.5 M11 6 L8.5 8.5" />
      </button>
      <div className="rail-menu" ref={clearRef}>
        <button type="button" className="rail-btn danger" title="Clear drawings" disabled={mine + agent === 0} onClick={() => setClearOpen((v) => !v)}>
          <Icon d="M3 5 H13 M6 5 V3 H10 V5 M4.5 5 L5.5 14 H10.5 L11.5 5" />
        </button>
        {clearOpen && (
          <div className="menu-pop rail-pop">
            <p className="label">Clear on {symbol}</p>
            <button type="button" className="menu-row" disabled={mine === 0} onClick={() => (clear(key, "you"), setClearOpen(false))}>
              <span>My drawings</span>
              <span className="num">{mine}</span>
            </button>
            <button type="button" className="menu-row" disabled={agent === 0} onClick={() => (clear(key, "agent"), setClearOpen(false))}>
              <span>Agent&rsquo;s drawings</span>
              <span className="num">{agent}</span>
            </button>
            <button type="button" className="menu-row danger" onClick={() => (clear(key, "all"), setClearOpen(false))}>
              <span>Everything</span>
              <span className="num">{mine + agent}</span>
            </button>
            <p className="menu-note">Undo brings them back.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function Icon({ d, fill }: { d: string; fill?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <path d={d} fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
