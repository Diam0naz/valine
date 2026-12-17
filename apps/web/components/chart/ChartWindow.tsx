"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { STUDY_TYPES, studyKey, studyLabel, type Study } from "@/lib/chart/analysis";
import { CandleFeed, useCandleFeed } from "@/lib/chart/feed";
import { fmtCompact, fmtPercent, fmtPrice } from "@/lib/chart/format";
import { binance, binancePair, useTickers } from "@/lib/chart/market";
import { onchain } from "@/lib/chart/onchain";
import { TIMEFRAMES, type ConnectionStatus } from "@/lib/chart/types";
import { useYield } from "@/lib/yield/store";
import { chartKey, LAYOUT_PANES, type Layout, type PaneSpec } from "@/lib/terminal/model";
import { useTerminal } from "@/lib/terminal/store";
import { useTrading } from "../trading";
import { useWatchers } from "../watchers";
import { Window } from "../ui/Window";
import { ChartPane, type ChartLine } from "./ChartPane";
import { DrawRail } from "./drawing/DrawRail";

const JOURNAL_LINES = 3;
const LAYOUT_OPTIONS: { value: Layout; label: string; glyph: string }[] = [
  { value: "1", label: "One chart", glyph: "▢" },
  { value: "2h", label: "Two side by side", glyph: "◫" },
  { value: "2v", label: "Two stacked", glyph: "⊟" },
  { value: "4", label: "Four", glyph: "⊞" },
];
const QUICK_STUDIES: Study[] = [
  { type: "ema", period: 20 },
  { type: "ema", period: 50 },
  { type: "ema", period: 200 },
  { type: "sma", period: 50 },
  { type: "bollinger", period: 20 },
  { type: "vwap" },
  { type: "rsi", period: 14 },
  { type: "macd" },
];

/** The chart window: toolbar for the active pane, the drawing rail, and a grid of 1-4 charts. */
export function ChartWindow() {
  const layout = useTerminal((s) => s.layout);
  const panes = useTerminal((s) => s.panes);
  const active = useTerminal((s) => s.activePane);
  const n = LAYOUT_PANES[layout];
  const pane = panes[active]!;

  return (
    <Window
      className="chart-window"
      bodyClassName="chart-panel"
      title={
        <>
          {pane.symbol} {pane.source === "onchain" ? "· on-chain" : "/ USDT"}
        </>
      }
      meta={n > 1 ? `pane ${active + 1} of ${n}` : pane.timeframe}
      actions={<LayoutPicker />}
    >
      <Toolbar pane={pane} index={active} />
      <div className="chart-body">
        <DrawRail symbol={pane.symbol} />
        <div className={`chart-grid layout-${layout}`}>
          {panes.slice(0, n).map((p, i) => (
            <ChartCell key={i} index={i} pane={p} active={i === active} multi={n > 1} />
          ))}
        </div>
      </div>
    </Window>
  );
}

function LayoutPicker() {
  const layout = useTerminal((s) => s.layout);
  const setLayout = useTerminal((s) => s.setLayout);
  return (
    <div className="layout-picker" role="group" aria-label="Chart layout">
      {LAYOUT_OPTIONS.map((o) => (
        <button key={o.value} type="button" className={layout === o.value ? "on" : ""} title={o.label} onClick={() => setLayout(o.value)}>
          {o.glyph}
        </button>
      ))}
    </div>
  );
}

function Toolbar({ pane, index }: { pane: PaneSpec; index: number }) {
  const showToken = useTerminal((s) => s.showToken);
  const setPane = useTerminal((s) => s.setPane);
  const [draft, setDraft] = useState(pane.symbol);
  useEffect(() => setDraft(pane.symbol), [pane.symbol]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const v = draft.trim();
    if (!v) return;
    // A pasted mint goes straight to on-chain candles.
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) {
      void fetch(`/api/resolve?query=${encodeURIComponent(v)}`)
        .then((r) => r.json())
        .then((t: { mint?: string; symbol?: string }) => {
          if (t.mint && t.symbol) {
            showToken(index, t.symbol, t.mint);
            setPane(index, { source: "onchain" });
          }
        });
      return;
    }
    showToken(index, v.toUpperCase().replace(/[^A-Z0-9]/g, ""));
  }

  return (
    <div className="chart-toolbar">
      <form onSubmit={onSubmit} className="symbol-search">
        <span className="label">Pair</span>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          aria-label="Token symbol or mint"
          maxLength={44}
          spellCheck={false}
          placeholder="SOL or mint"
        />
      </form>
      <div className="segmented" role="group" aria-label="Timeframe">
        {TIMEFRAMES.map((t) => (
          <button key={t} type="button" className={t === pane.timeframe ? "on" : ""} onClick={() => setPane(index, { timeframe: t })}>
            {t}
          </button>
        ))}
      </div>
      <IndicatorMenu pane={pane} index={index} />
      <Stats pane={pane} />
    </div>
  );
}

function IndicatorMenu({ pane, index }: { pane: PaneSpec; index: number }) {
  const setPane = useTerminal((s) => s.setPane);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  const has = (s: Study) => pane.studies.some((x) => studyKey(x) === studyKey(s));
  const toggle = (s: Study) =>
    setPane(index, { studies: has(s) ? pane.studies.filter((x) => studyKey(x) !== studyKey(s)) : [...pane.studies, s].slice(-5) });

  return (
    <div className="menu" ref={ref}>
      <button type="button" className={`tool-button${pane.studies.length ? " on" : ""}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        ƒx Indicators{pane.studies.length ? ` · ${pane.studies.length}` : ""}
      </button>
      {open && (
        <div className="menu-pop">
          {QUICK_STUDIES.map((s) => (
            <button key={studyKey(s)} type="button" className={`menu-row${has(s) ? " on" : ""}`} onClick={() => toggle(s)}>
              <span>{studyLabel(s)}</span>
              <span className="check">{has(s) ? "✓" : ""}</span>
            </button>
          ))}
          <p className="menu-note">Up to 5. The chat can add these too ({STUDY_TYPES.join(", ")}).</p>
        </div>
      )}
    </div>
  );
}

/** 24h stats: Binance's ticker, or from the on-chain candles. */
function Stats({ pane }: { pane: PaneSpec }) {
  const pair = binancePair(pane.symbol);
  const ticker = useTickers(pane.source === "binance" ? [pair] : [])[pair];
  if (pane.source !== "binance" || !ticker) return null;
  const up = ticker.changePct >= 0;
  return (
    <dl className="stats">
      <div>
        <dt>Last</dt>
        <dd className={`num ${up ? "up" : "down"}`}>{fmtPrice(ticker.last)}</dd>
      </div>
      <div>
        <dt>24h</dt>
        <dd className={`num ${up ? "up" : "down"}`}>{fmtPercent(ticker.changePct)}</dd>
      </div>
      <div className="opt">
        <dt>High</dt>
        <dd className="num">{fmtPrice(ticker.high)}</dd>
      </div>
      <div className="opt">
        <dt>Low</dt>
        <dd className="num">{fmtPrice(ticker.low)}</dd>
      </div>
      <div className="opt">
        <dt>Vol</dt>
        <dd className="num">${fmtCompact(ticker.quoteVolume)}</dd>
      </div>
    </dl>
  );
}

const LEVEL_TONE = { above: "up", below: "down" } as const;

function ChartCell({ index, pane, active, multi }: { index: number; pane: PaneSpec; active: boolean; multi: boolean }) {
  const setActivePane = useTerminal((s) => s.setActivePane);
  const setPane = useTerminal((s) => s.setPane);
  const onchainMode = pane.source === "onchain" && !!pane.mint;
  const provider = onchainMode ? onchain : binance;
  const feedSymbol = onchainMode ? pane.mint! : binancePair(pane.symbol);
  const feed = useCandleFeed(provider, feedSymbol, pane.timeframe);
  const [status, setStatus] = useState<ConnectionStatus>("down");
  const [error, setError] = useState<string | null>(null);
  const { watches } = useWatchers();
  const { journal } = useTrading();
  const overlays = useYield((s) => s.overlays);
  const key = chartKey(pane.symbol);
  useEffect(() => publishFeed(index, feed), [index, feed]);

  useEffect(() => provider.subscribeStatus(setStatus), [provider]);
  useEffect(() => {
    setError(feed.error);
    return feed.subscribe(() => setError(feed.error));
  }, [feed]);

  // No Binance market, or Binance unreachable from this network: find the token on Solana and
  // chart its main pool instead. Typing the symbol again tries Binance first.
  const [fallbackFailed, setFallbackFailed] = useState(false);
  useEffect(() => {
    setFallbackFailed(false);
    if (pane.source !== "binance" || !error) return;
    let live = true;
    const viaMint = pane.mint
      ? Promise.resolve({ mint: pane.mint })
      : fetch(`/api/resolve?query=${encodeURIComponent(pane.symbol)}`).then((r) => r.json() as Promise<{ mint?: string }>);
    viaMint
      .then((t) => {
        if (!live) return;
        if (t.mint) setPane(index, { source: "onchain", mint: t.mint });
        else setFallbackFailed(true);
      })
      .catch(() => live && setFallbackFailed(true));
    return () => {
      live = false;
    };
  }, [error, pane.source, pane.mint, pane.symbol, index, setPane]);

  const lines = useMemo(() => {
    const sym = pane.symbol.toUpperCase();
    const out: ChartLine[] = [];
    for (const w of watches) {
      if (w.triggeredAt !== null || w.symbol.toUpperCase() !== sym) continue;
      out.push({ price: w.level, tone: LEVEL_TONE[w.direction], title: `WATCH ${w.direction === "above" ? "↑" : "↓"}${w.order ? ` ${w.order.side.toUpperCase()}` : ""}` });
    }
    const trades = journal.filter((e) => e.status === "filled" && e.symbol.toUpperCase() === sym && e.entryPrice);
    for (const e of trades.slice(0, JOURNAL_LINES)) {
      out.push({ price: e.entryPrice!, tone: "accent", title: `${e.side.toUpperCase()}${e.mode === "paper" ? " (paper)" : ""}`, dotted: true });
      if (e.invalidationPrice && !e.invalidatedAt) out.push({ price: e.invalidationPrice, tone: "down", title: "WRONG IF", dotted: true });
    }
    // Paper yield overlays on this token: entry, and the liquidation price of any borrow.
    for (const o of overlays) {
      if (o.mint !== pane.mint && o.symbol.toUpperCase() !== sym) continue;
      out.push({ price: o.entryPrice, tone: "accent", title: `${o.kind === "lend" ? "LENT" : "BORROW"} (paper)`, dotted: true });
      if (o.liquidationPrice) out.push({ price: o.liquidationPrice, tone: "down", title: "LIQ" });
    }
    return out;
  }, [watches, journal, overlays, pane.symbol, pane.mint]);

  const label = `${pane.symbol}${onchainMode ? " · on-chain" : "/USDT"} · ${pane.timeframe}`;
  return (
    <div className={`chart-cell${active ? " active" : ""}${multi ? " multi" : ""}`} onPointerDownCapture={() => !active && setActivePane(index)}>
      <ChartPane feed={feed} symbol={pane.symbol} label={label} chartKey={key} active={active} lines={lines} studies={pane.studies} />
      {multi && <span className={`cell-led led ${status}`} title={`${provider.name}: ${status}`} />}
      {error && (pane.source === "onchain" || fallbackFailed) && (
        <p className="chart-error">
          Couldn&rsquo;t load candles for {pane.symbol} ({error}).
        </p>
      )}
    </div>
  );
}

/* The engine (Jev) reads the candles each pane is already loading, instead of fetching twice. */
const feeds = new Map<number, CandleFeed>();
const feedListeners = new Set<() => void>();
function publishFeed(index: number, feed: CandleFeed) {
  if (feeds.get(index) === feed) return;
  feeds.set(index, feed);
  queueMicrotask(() => feedListeners.forEach((cb) => cb()));
}
export function paneFeeds(): ReadonlyMap<number, CandleFeed> {
  return feeds;
}
export function onPaneFeeds(cb: () => void): () => void {
  feedListeners.add(cb);
  return () => feedListeners.delete(cb);
}
