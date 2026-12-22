"use client";

import { OfflineBadge } from "./OfflineBadge";
import { useEffect, useState } from "react";
import type { ConnectionStatus } from "@/lib/chart/types";
import { binance } from "@/lib/chart/market";
import { usePulse } from "@/lib/pulse/store";
import type { WindowId } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { useMarkets, type View } from "@/lib/markets/store";
import { Settings } from "./Settings";
import { useTrading } from "./trading";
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
  const view = useMarkets((s) => s.view);
  return (
    <nav className="menubar" aria-label="Valine">
      <div className="menubar-left">
        <span className="brand" aria-label="Valine">
          {/* eslint-disable-next-line @next/next/no-img-element -- static SVG from public/brand */}
          <img className="brand-mark" src="/brand/valine-mark.svg" alt="" width={20} height={12} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="brand-word" src="/brand/valine-wordmark-white.svg" alt="Valine" height={9} />
        </span>
        <ViewSwitch view={view} />
        {open &&
          view === "terminal" &&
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
        <OfflineBadge />
        <KillSwitch />
        <PulseButton />
        <Settings />
        <WalletPanel />
        <FeedStatus />
        <Clock />
      </div>
    </nav>
  );
}

const VIEWS: { id: View; label: string }[] = [
  { id: "markets", label: "Markets" },
  { id: "terminal", label: "Terminal" },
];

/** Markets (tokenized stocks vs the real share) or the trading terminal. */
function ViewSwitch({ view }: { view: View }) {
  const setView = useMarkets((s) => s.setView);
  return (
    <span className="view-switch" role="tablist" aria-label="Screen">
      {VIEWS.map((v) => (
        <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={`view-tab${view === v.id ? " on" : ""}`} onClick={() => setView(v.id)}>
          {v.label}
        </button>
      ))}
    </span>
  );
}

/** One tap stops every order, exits included. Turning it back off asks first. */
function KillSwitch() {
  const { settings, setKillSwitch } = useTrading();
  const on = settings.killSwitch;
  const toggle = () => {
    if (!on) return setKillSwitch(true);
    if (window.confirm("Turn the kill switch off? Orders can be confirmed again, under your usual limits.")) setKillSwitch(false);
  };
  return (
    <button
      type="button"
      className={`kill-switch${on ? " on" : ""}`}
      onClick={toggle}
      aria-pressed={on}
      title={on ? "Kill switch on: every order is blocked. Click to turn it off." : "Kill switch: one tap blocks every order, exits included"}
    >
      {on ? "STOPPED" : "STOP"}
    </button>
  );
}

/** Pulse at a glance: is the System 1 layer watching, thinking, and has it seen anything new. */
function PulseButton() {
  const { enabled, status, watching, unread, take } = usePulse();
  const armed = usePulse((s) => s.plans.filter((p) => p.firedAt === null).length);
  const open = () => {
    const t = useTerminal.getState();
    t.setActivityTab("pulse");
    t.setOpen("activity", true);
  };
  const led = !enabled ? "down" : status === "thinking" ? "connecting" : status === "watching" ? "live" : "armed";
  return (
    <button
      type="button"
      className={`menu-item pulse-status${take?.priority === "act" && unread ? " hot" : ""}`}
      onClick={open}
      title={take ? `Pulse: ${take.take}` : "Pulse, the fast layer: watches every chart on screen"}
    >
      <span className={`led ${led}`} />
      Pulse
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
