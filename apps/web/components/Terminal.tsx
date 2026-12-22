"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle } from "react-resizable-panels";
import { ChartWindow } from "@/components/chart/ChartWindow";
import { Chat } from "@/components/Chat";
import { Feed } from "@/components/Feed";
import { Attention } from "@/components/social/Attention";
import { PulseEngine } from "@/components/pulse/PulseEngine";
import { YieldWatch } from "@/components/pulse/YieldWatch";
import { PortfolioWatch } from "@/components/portfolio/PortfolioWatch";
import { PortfolioPanel } from "@/components/portfolio/PortfolioPanel";
import { CoachPanel } from "@/components/coach/CoachPanel";
import { LabPanel } from "@/components/lab/LabPanel";
import { LiveRuleWatch } from "@/components/lab/LiveRuleWatch";
import { PaperRecordWatch } from "@/components/pulse/PaperRecordWatch";
import { usePortfolio } from "@/lib/portfolio/store";
import { Pulse } from "@/components/pulse/Pulse";
import { Journal } from "@/components/Journal";
import { MenuBar } from "@/components/MenuBar";
import { MarketsView } from "@/components/markets/MarketsView";
import { useMarkets } from "@/lib/markets/store";
import { useTrading } from "@/components/trading";
import { Watchlist } from "@/components/Watchlist";
import { WatchersPanel } from "@/components/WatchersPanel";
import { YieldPanel } from "@/components/yield/YieldPanel";
import { useYield } from "@/lib/yield/store";
import { useWatchers } from "@/components/watchers";
import { Window } from "@/components/ui/Window";
import { usePulse } from "@/lib/pulse/store";
import type { ActivityTab, LeftTab, WindowId } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";

const NARROW = "(max-width: 960px)";

/**
 * The desk: feed/watchlist | chart grid over activity (the Pulse, watchers, journal) | chat.
 * Everything lives in the terminal store, so the agent can drive it like the user does: windows open
 * and close from the store, panes resize and remember their sizes, Alt+1/2/3 toggle windows.
 */
export function Terminal() {
  const narrow = useMedia(NARROW);
  const view = useMarkets((s) => s.view);
  const open = useTerminal((s) => s.open);
  const setOpen = useTerminal((s) => s.setOpen);

  const refs: Record<WindowId, RefObject<ImperativePanelHandle | null>> = {
    left: useRef<ImperativePanelHandle>(null),
    activity: useRef<ImperativePanelHandle>(null),
    chat: useRef<ImperativePanelHandle>(null),
  };

  // The store says which windows are open (the user or the agent may change it); panels follow.
  useEffect(() => {
    if (narrow) return;
    for (const id of Object.keys(refs) as WindowId[]) {
      const p = refs[id].current;
      if (!p) continue;
      if (open[id] && p.isCollapsed()) p.expand();
      else if (!open[id] && !p.isCollapsed()) p.collapse();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, narrow]);

  useEffect(() => {
    const keys: Record<string, WindowId> = { "1": "left", "2": "activity", "3": "chat" };
    const onKey = (e: KeyboardEvent) => {
      const id = e.altKey && !e.ctrlKey && !e.metaKey ? keys[e.code.replace("Digit", "")] : undefined;
      if (!id) return;
      e.preventDefault();
      const s = useTerminal.getState();
      s.setOpen(id, !s.open[id]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = (id: WindowId) => setOpen(id, !useTerminal.getState().open[id]);
  const close = (id: WindowId) => (narrow ? undefined : () => setOpen(id, false));

  const left = <LeftWindow onClose={close("left")} />;
  const chart = <ChartWindow />;
  const activity = <ActivityWindow onClose={close("activity")} />;
  const chat = (
    <Window title="Chat" meta="system 2" onClose={close("chat")} bodyClassName="flush">
      <Chat />
    </Window>
  );

  return (
    <div className="desktop">
      <PulseEngine />
      <YieldWatch />
      <PortfolioWatch />
      <LiveRuleWatch />
      <PaperRecordWatch />
      <MenuBar open={narrow ? null : open} onToggle={toggle} />
      <KillBanner />
      {/* Markets sits over the desk instead of replacing it: the chat, charts and watchers stay mounted. */}
      {view === "markets" && <MarketsView />}
      {narrow ? (
        <div className="stack">
          <div className="stack-chart">{chart}</div>
          <div className="stack-chat">{chat}</div>
          <div className="stack-short">{activity}</div>
          <div className="stack-short">{left}</div>
        </div>
      ) : (
        <div className="workspace">
          <PanelGroup direction="horizontal" autoSaveId="valine.layout.h2">
            <Pane id="left" paneRef={refs.left} order={1} defaultSize={19} minSize={13} maxSize={30} onOpen={setOpen}>
              {left}
            </Pane>
            <Gutter />
            <Panel order={2} defaultSize={55} minSize={30}>
              <PanelGroup direction="vertical" autoSaveId="valine.layout.v2">
                <Panel order={1} defaultSize={68} minSize={30}>
                  {chart}
                </Panel>
                <Gutter />
                <Pane id="activity" paneRef={refs.activity} order={2} defaultSize={32} minSize={14} maxSize={60} onOpen={setOpen}>
                  {activity}
                </Pane>
              </PanelGroup>
            </Panel>
            <Gutter />
            <Pane id="chat" paneRef={refs.chat} order={3} defaultSize={26} minSize={18} maxSize={45} onOpen={setOpen}>
              {chat}
            </Pane>
          </PanelGroup>
        </div>
      )}
    </div>
  );
}

/** While the kill switch is on, say so across the whole desk: no order goes anywhere. */
function KillBanner() {
  const { settings } = useTrading();
  if (!settings.killSwitch) return null;
  return <div className="kill-banner">Kill switch on: every order is blocked, exits included. Turn it off with STOPPED in the menu bar.</div>;
}

/** A collapsible panel that reports open/closed back to the store. */
function Pane({
  id,
  paneRef,
  onOpen,
  children,
  ...size
}: {
  id: WindowId;
  paneRef: RefObject<ImperativePanelHandle | null>;
  onOpen: (id: WindowId, open: boolean) => void;
  order: number;
  defaultSize: number;
  minSize: number;
  maxSize: number;
  children: ReactNode;
}) {
  return (
    <Panel
      ref={paneRef}
      id={id}
      collapsible
      collapsedSize={0}
      onCollapse={() => onOpen(id, false)}
      onExpand={() => onOpen(id, true)}
      {...size}
    >
      {children}
    </Panel>
  );
}

function Gutter() {
  return <PanelResizeHandle className="gutter" />;
}

function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; count?: number; hot?: boolean }[]; value: T; onChange: (t: T) => void }) {
  return (
    <span className="tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          className={`tab${value === t.id ? " on" : ""}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {!!t.count && <span className={`tab-count${t.hot ? " hot" : ""}`}>{t.count > 99 ? "99+" : t.count}</span>}
        </button>
      ))}
    </span>
  );
}

function LeftWindow({ onClose }: { onClose?: () => void }) {
  const tab = useTerminal((s) => s.leftTab);
  const setTab = useTerminal((s) => s.setLeftTab);
  const tabs: { id: LeftTab; label: string }[] = [
    { id: "feed", label: "Feed" },
    { id: "attention", label: "Attention" },
    { id: "watchlist", label: "Watchlist" },
  ];
  return (
    <Window onClose={onClose} bodyClassName="flush" title={<Tabs tabs={tabs} value={tab} onChange={setTab} />}>
      {tab === "feed" ? <Feed /> : tab === "attention" ? <Attention /> : <Watchlist />}
    </Window>
  );
}

function ActivityWindow({ onClose }: { onClose?: () => void }) {
  const tab = useTerminal((s) => s.activityTab);
  const setTab = useTerminal((s) => s.setActivityTab);
  const { watches } = useWatchers();
  const { journal } = useTrading();
  const unread = usePulse((s) => s.unread);
  const firedPlans = usePulse((s) => s.plans.filter((p) => p.firedAt !== null).length);
  const pending = watches.filter((w) => w.triggeredAt === null).length;
  const overlays = useYield((s) => s.overlays.length);
  const danger = usePortfolio((s) => s.dangers.filter((d) => d.severity === "alert").length + (s.pending ? 1 : 0));
  const tabs: { id: ActivityTab; label: string; count?: number; hot?: boolean }[] = [
    { id: "pulse", label: "Pulse", count: tab === "pulse" ? firedPlans : unread, hot: firedPlans > 0 },
    { id: "coach", label: "Coach" },
    { id: "lab", label: "Lab" },
    { id: "portfolio", label: "Portfolio", count: danger, hot: danger > 0 },
    { id: "yield", label: "Yield", count: overlays },
    { id: "watchers", label: "Watchers", count: pending },
    { id: "journal", label: "Journal", count: journal.length },
  ];
  return (
    <Window onClose={onClose} title={<Tabs tabs={tabs} value={tab} onChange={setTab} />}>
      {tab === "pulse" ? <Pulse /> : tab === "coach" ? <CoachPanel /> : tab === "lab" ? <LabPanel /> : tab === "portfolio" ? <PortfolioPanel /> : tab === "yield" ? <YieldPanel /> : tab === "watchers" ? <WatchersPanel /> : <Journal />}
    </Window>
  );
}

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    setMatch(mq.matches);
    const on = (e: MediaQueryListEvent) => setMatch(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}
