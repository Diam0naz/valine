"use client";

import { useEffect, useState } from "react";
import type { ConnectionStatus } from "@/lib/chart/types";
import { binance } from "@/lib/chart/market";
import { useJev } from "@/lib/jev/store";
import type { WindowId } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { Settings } from "./Settings";
import { WalletPanel } from "./WalletPanel";

const PANES: { id: WindowId; label: string; key: string }[] = [
  { id: "left", label: "Feed", key: "1" },
  { id: "activity", label: "Activity", key: "2" },
  { id: "chat", label: "Chat", key: "3" },
];

/** The desktop menubar: brand, which windows are open, risk/mode, wallet, feed and clock. */
export function MenuBar({
  open,
  onToggle,
}: {
  /** null when the layout doesn't collapse panes (narrow screens) */
  open: Record<WindowId, boolean> | null;
  onToggle: (id: WindowId) => void;
}) {
  return (
    <nav className="menubar" aria-label="Valine">
      <div className="menubar-left">
        <span className="brand">
          <span className="brand-mark" aria-hidden>
            ◆
          </span>
          valine
        </span>
        {open &&
          PANES.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`menu-item${open[p.id] ? " on" : ""}`}
              onClick={() => onToggle(p.id)}
              title={`${open[p.id] ? "Hide" : "Show"} ${p.label} (Alt+${p.key})`}
              aria-pressed={open[p.id]}
            >
              {p.label}
            </button>
          ))}
      </div>
      <div className="menubar-right">
        <JevStatus />
        <Settings />
        <WalletPanel />
        <FeedStatus />
        <Clock />
      </div>
    </nav>
  );
}

/** Jev at a glance: is the System 1 layer watching, thinking, and has it seen anything new. */
function JevStatus() {
  const { enabled, status, watching, unread, take } = useJev();
  const armed = useJev((s) => s.plans.filter((p) => p.firedAt === null).length);
  const open = () => {
    const t = useTerminal.getState();
    t.setActivityTab("pulse");
    t.setOpen("activity", true);
  };
  const led = !enabled ? "down" : status === "thinking" ? "connecting" : status === "watching" ? "live" : "armed";
  return (
    <button
      type="button"
      className={`menu-item jev-status${take?.priority === "act" && unread ? " hot" : ""}`}
      onClick={open}
      title={take ? `Jev: ${take.take}` : "Jev, the fast layer: watches every chart on screen"}
    >
      <span className={`led ${led}`} />
      Jev
      <span className="muted num">
        {enabled ? `${watching}▦` : "off"}
        {armed ? ` · ${armed} armed` : ""}
      </span>
      {unread > 0 && <span className="tab-count">{unread > 99 ? "99+" : unread}</span>}
    </button>
  );
}

function FeedStatus() {
  const [status, setStatus] = useState<ConnectionStatus>("down");
  useEffect(() => binance.subscribeStatus(setStatus), []);
  const label = status === "live" ? "Live" : status === "connecting" ? "Connecting" : "Offline";
  return (
    <span className="menu-status" title={`Binance market data: ${label.toLowerCase()}`}>
      <span className={`led ${status}`} />
      {label}
    </span>
  );
}

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <time className="menu-clock num" suppressHydrationWarning>
      {now ? now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : ""}
    </time>
  );
}
