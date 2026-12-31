"use client";

import { OfflineBadge } from "./OfflineBadge";
import { useEffect, useState } from "react";
import type { ConnectionStatus } from "@/lib/chart/types";
import { binance } from "@/lib/chart/market";
import { onchain } from "@/lib/chart/onchain";
import { useNetwork } from "@/lib/network-store";
import { LAYOUT_PANES } from "@/lib/terminal/model";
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
        <NetworkChip />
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

/**
 * Market data at a glance, for the charts on screen: Binance's stream for Binance charts, on-chain
 * polling for on-chain ones. Before, this showed Binance's stream alone, which reads "down" whenever
 * no Binance chart is open (an on-chain chart only), so the bar said offline when nothing was wrong.
 */
function FeedStatus() {
  const [bin, setBin] = useState<ConnectionStatus>("down");
  const [chain, setChain] = useState<ConnectionStatus>("down");
  useEffect(() => binance.subscribeStatus(setBin), []);
  useEffect(() => onchain.subscribeStatus(setChain), []);
  const sources = useTerminal((s) => {
    const shown = s.panes.slice(0, LAYOUT_PANES[s.layout]);
    return `${shown.some((p) => p.source !== "onchain") ? "b" : ""}${shown.some((p) => p.source === "onchain") ? "c" : ""}`;
  });
  const used: { name: string; status: ConnectionStatus }[] = [
    ...(sources.includes("b") ? [{ name: "Binance stream", status: bin }] : []),
    ...(sources.includes("c") ? [{ name: "On-chain prices", status: chain }] : []),
  ];
  // A feed reads "down" until its chart subscribes, so give it a few seconds after load before
  // calling it down.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSettled(true), 8000);
    return () => clearTimeout(t);
  }, []);
  const worst: ConnectionStatus = used.some((u) => u.status === "down") ? "down" : used.some((u) => u.status === "connecting") ? "connecting" : "live";
  const status: ConnectionStatus = worst === "down" && !settled ? "connecting" : worst;
  const label = status === "live" ? "Live" : status === "connecting" ? "Connecting" : "Data down";
  const word = (x: ConnectionStatus) => (x === "live" ? "live" : x === "connecting" ? "connecting" : "not answering");
  return (
    <span className="menu-status" title={`Market data for the charts on screen:\n${used.map((u) => `${u.name}: ${word(u.status)}`).join("\n")}`}>
      <span className={`led ${status}`} />
      {label}
    </span>
  );
}

/** Devnet or Mainnet: a tap opens the Portfolio, where the switch is. */
function NetworkChip() {
  const cluster = useNetwork((s) => s.cluster);
  const open = () => {
    const t = useTerminal.getState();
    t.setActivityTab("portfolio");
    t.setOpen("activity", true);
  };
  return (
    <button
      type="button"
      className={`menu-item net-chip ${cluster}`}
      onClick={open}
      title={cluster === "devnet" ? "Devnet: test funds, every order is paper. Switch in Portfolio." : "Mainnet: your real wallet. Switch in Portfolio."}
    >
      {cluster === "devnet" ? "Devnet" : "Mainnet"}
    </button>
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
