"use client";

import { sideOk, snapPrice, useLevels } from "@/lib/chart/levels";
import { normSymbol } from "@/lib/known-tokens";
import { cachedJson } from "@/lib/offline/fetch";
import { savedAt as savedLabel } from "@/lib/offline/fetch";
import { isOffline } from "@/lib/offline/status";
import { knownMint } from "@/lib/known-tokens";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { STUDY_GROUPS, STUDY_INFO, STUDY_TYPES, defaultPeriod, parseStudy, studyKey, studyLabel, type Study } from "@/lib/chart/analysis";
import { MAX_STUDIES } from "@/lib/chart/actions";
import { refresh, useRefresh } from "@/lib/chart/refresh";
import type { RefreshStats } from "@/lib/chart/scheduler";
import { CHART_STYLES, STYLE_ABOUT, STYLE_LABEL, type ChartStyle } from "@/lib/chart/styles";
import { CandleFeed, useCandleFeed, useOptionalFeed } from "@/lib/chart/feed";
import { useReplay, type ReplayFeed } from "@/lib/chart/replay";
import { pct, ruleChanges } from "@/lib/chart/signals";
import { buildRule } from "@/lib/lab/rules";
import { useLab } from "@/lib/lab/store";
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
import { ChartPane, type ChartLine, type CompareOverlay, type TradeMarker } from "./ChartPane";
import { DrawRail } from "./drawing/DrawRail";

const JOURNAL_LINES = 3;
const LAYOUT_OPTIONS: { value: Layout; label: string; glyph: string }[] = [
  { value: "1", label: "One chart", glyph: "▢" },
  { value: "2h", label: "Two side by side", glyph: "◫" },
  { value: "2v", label: "Two stacked", glyph: "⊟" },
  { value: "4", label: "Four", glyph: "⊞" },
];
const QUICK_COMPARE = ["BTC", "SOL", "ETH", "JUP"];
const REPLAY_SPEEDS = [1, 3, 10];
/** One-tap favourites at the top of the indicator menu. */
const QUICK_STUDIES: Study[] = [
  { type: "ema", period: 20 },
  { type: "ema", period: 50 },
  { type: "ema", period: 200 },
  { type: "bollinger", period: 20 },
  { type: "vwap" },
  { type: "rsi", period: 14 },
  { type: "macd" },
  { type: "supertrend", period: 10 },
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
      void cachedJson<{ mint?: string; symbol?: string }>(`/api/resolve?query=${encodeURIComponent(v)}`, { source: "Lookups" })
        .then(({ data: t }) => {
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
      <StyleMenu pane={pane} index={index} />
      <IndicatorMenu pane={pane} index={index} />
      <ScaleMenu pane={pane} index={index} />
      <SpeedMeter />
      <ReplayButton index={index} />
      <Stats pane={pane} />
    </div>
  );
}

/** Closes a menu on a press outside it. */
function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && close();
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open, close]);
  return ref;
}

/** How the price is drawn: candles, Heikin Ashi, bars, a line… */
function StyleMenu({ pane, index }: { pane: PaneSpec; index: number }) {
  const setPane = useTerminal((s) => s.setPane);
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, useCallback(() => setOpen(false), []));
  const style: ChartStyle = pane.style ?? "candles";
  const pick = (st: ChartStyle) => {
    setPane(index, { style: st === "candles" ? undefined : st });
    setOpen(false);
  };
  return (
    <div className="menu" ref={ref}>
      <button type="button" className={`tool-button${style !== "candles" ? " on" : ""}`} onClick={() => setOpen((v) => !v)} aria-expanded={open} title="Chart style">
        {STYLE_GLYPH[style]} {style === "candles" ? "Style" : STYLE_LABEL[style]}
      </button>
      {open && (
        <div className="menu-pop style-pop">
          {CHART_STYLES.map((st) => (
            <button key={st} type="button" className={`menu-row${st === style ? " on" : ""}`} onClick={() => pick(st)} title={STYLE_ABOUT[st]}>
              <span>
                <span className="style-glyph">{STYLE_GLYPH[st]}</span> {STYLE_LABEL[st]}
              </span>
              <span className="check">{st === style ? "✓" : ""}</span>
            </button>
          ))}
          <p className="menu-note">{STYLE_ABOUT[style]}</p>
        </div>
      )}
    </div>
  );
}

const STYLE_GLYPH: Record<ChartStyle, string> = {
  candles: "▮",
  hollow: "▯",
  heikin: "▰",
  bars: "╫",
  line: "╱",
  steps: "┘",
  area: "◣",
  baseline: "⫶",
};

function IndicatorMenu({ pane, index }: { pane: PaneSpec; index: number }) {
  const setPane = useTerminal((s) => s.setPane);
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const ref = useOutside(open, useCallback(() => setOpen(false), []));
  const has = (s: Study) => pane.studies.some((x) => studyKey(x) === studyKey(s));
  const full = pane.studies.length >= MAX_STUDIES;
  const toggle = (s: Study) =>
    setPane(index, { studies: has(s) ? pane.studies.filter((x) => studyKey(x) !== studyKey(s)) : [...pane.studies, s].slice(-MAX_STUDIES) });
  const remove = (i: number) => setPane(index, { studies: pane.studies.filter((_, j) => j !== i) });
  const setPeriod = (i: number, period: number) => {
    const next = parseStudy({ ...pane.studies[i], period });
    if (!next) return;
    setPane(index, { studies: pane.studies.map((s, j) => (j === i ? next : s)) });
  };
  const q = find.trim().toLowerCase();
  const matches = (t: (typeof STUDY_TYPES)[number]) =>
    !q || t.includes(q) || STUDY_INFO[t].name.toLowerCase().includes(q) || STUDY_INFO[t].about.toLowerCase().includes(q);

  return (
    <div className="menu" ref={ref}>
      <button type="button" className={`tool-button${pane.studies.length ? " on" : ""}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        ƒx Indicators{pane.studies.length ? ` · ${pane.studies.length}` : ""}
      </button>
      {open && (
        <div className="menu-pop ind-pop">
          {pane.studies.length > 0 && (
            <div className="ind-on">
              <span className="label">On this chart</span>
              {pane.studies.map((s, i) => (
                <div key={studyKey(s)} className="ind-row on">
                  <span title={STUDY_INFO[s.type].about}>{STUDY_INFO[s.type].name}</span>
                  {defaultPeriod(s.type) !== undefined ? (
                    <input
                      type="number"
                      min={2}
                      max={400}
                      defaultValue={s.period ?? defaultPeriod(s.type)}
                      aria-label={`${STUDY_INFO[s.type].name} length`}
                      onBlur={(e) => setPeriod(i, Number(e.target.value))}
                      onKeyDown={(e) => e.key === "Enter" && setPeriod(i, Number((e.target as HTMLInputElement).value))}
                    />
                  ) : (
                    <span className="ind-fixed">{studyLabel(s).replace(STUDY_INFO[s.type].name, "").trim()}</span>
                  )}
                  <button type="button" className="ind-x" onClick={() => remove(i)} aria-label={`Remove ${studyLabel(s)}`}>
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="chip-row">
            {QUICK_STUDIES.map((s) => (
              <button key={studyKey(s)} type="button" className={`chip${has(s) ? " on" : ""}`} disabled={full && !has(s)} onClick={() => toggle(s)}>
                {studyLabel(s)}
              </button>
            ))}
          </div>
          <input className="ind-find" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find an indicator" aria-label="Find an indicator" />
          <div className="ind-list">
            {STUDY_GROUPS.map((g) => {
              const types = STUDY_TYPES.filter((t) => STUDY_INFO[t].group === g && matches(t));
              if (!types.length) return null;
              return (
                <div key={g}>
                  <span className="label">{g}</span>
                  {types.map((t) => {
                    const s: Study = defaultPeriod(t) === undefined ? { type: t } : { type: t, period: defaultPeriod(t) };
                    const on = pane.studies.some((x) => x.type === t);
                    return (
                      <button
                        key={t}
                        type="button"
                        className={`menu-row${on ? " on" : ""}`}
                        disabled={full && !has(s)}
                        onClick={() => toggle(s)}
                        title={STUDY_INFO[t].about}
                      >
                        <span>
                          {STUDY_INFO[t].name} <span className="ind-about">{STUDY_INFO[t].about}</span>
                        </span>
                        <span className="check">{has(s) ? "✓" : ""}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <p className="menu-note">
            Up to {MAX_STUDIES} per chart. Change a length in &ldquo;On this chart&rdquo;. The chat can add any of these too.
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Smart refresh and its speed meter: frames a second, chart work per frame, and how many live
 * updates were merged or held back for panes you can't see. Turning it off shows the difference.
 */
function SpeedMeter() {
  const { smart, meter, setSmart, setMeter } = useRefresh();
  const ref = useOutside(meter, useCallback(() => setMeter(false), [setMeter]));
  const [st, setSt] = useState<(RefreshStats & { fps: number }) | null>(null);
  useEffect(() => {
    if (!meter) return;
    let frames = 0;
    let raf = requestAnimationFrame(function count() {
      frames++;
      raf = requestAnimationFrame(count);
    });
    refresh.takeStats();
    const timer = setInterval(() => {
      setSt({ ...refresh.takeStats(), fps: frames });
      frames = 0;
    }, 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, [meter]);
  const saved = st && st.requested > 0 ? Math.round((1 - st.drawn / st.requested) * 100) : 0;
  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className={`tool-button${smart ? " on" : ""}`}
        onClick={() => setMeter(!meter)}
        aria-expanded={meter}
        title="Smart refresh: the chart you're using redraws first, hidden charts rest, live ticks are merged"
      >
        ⚡{meter && st ? ` ${st.fps} fps` : ""}
      </button>
      {meter && (
        <div className="menu-pop speed-pop">
          <label className="speed-toggle">
            <input type="checkbox" checked={smart} onChange={(e) => setSmart(e.target.checked)} /> Smart refresh
          </label>
          <p className="menu-note">
            {smart
              ? "The chart you're using redraws every frame. Other charts slow down only when the work gets heavy, and charts you can't see rest until you come back. Live ticks that land in the same frame are drawn once, and only the newest bars are redrawn."
              : "Off: every tick is drawn the moment it arrives, and indicators redraw in full once a second."}
          </p>
          {st ? (
            <dl className="speed-stats">
              <dt>Frames a second</dt>
              <dd>{st.fps}</dd>
              <dt>Chart work per frame</dt>
              <dd>
                {st.avgMs.toFixed(1)} ms <span className="ind-about">worst {st.maxMs.toFixed(1)}</span>
              </dd>
              <dt>Live updates</dt>
              <dd>
                {st.requested}/s{smart && st.requested > 0 ? <span className="ind-about"> {saved}% merged or held</span> : null}
              </dd>
              <dt>Charts resting</dt>
              <dd>
                {st.asleep} of {st.panes}
              </dd>
            </dl>
          ) : (
            <p className="menu-note">Measuring…</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Price axis (linear or log) and a compare overlay, which puts both tokens on a % axis. */
function ScaleMenu({ pane, index }: { pane: PaneSpec; index: number }) {
  const setPane = useTerminal((s) => s.setPane);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  const compareWith = (sym: string | undefined) => {
    setPane(index, { compare: sym });
    setOpen(false);
  };
  const own = normSymbol(pane.symbol);
  const label = pane.compare ? `vs ${pane.compare}` : pane.scale === "log" ? "Log" : "Scale";
  return (
    <div className="menu" ref={ref}>
      <button
        type="button"
        className={`tool-button${pane.compare || pane.scale === "log" ? " on" : ""}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="Price axis and compare"
      >
        {label}
      </button>
      {open && (
        <div className="menu-pop scale-pop">
          <div className="segmented" role="group" aria-label="Price axis">
            {(["linear", "log"] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                className={(pane.scale ?? "linear") === sc && !pane.compare ? "on" : ""}
                onClick={() => setPane(index, { scale: sc, compare: undefined })}
              >
                {sc === "linear" ? "Linear" : "Log"}
              </button>
            ))}
          </div>
          <p className="menu-note">Log: equal % moves take equal height. Good for long ranges and big moves.</p>
          <div className="menu-sub">Compare with</div>
          <div className="compare-picks">
            {QUICK_COMPARE.filter((x) => x !== own).map((x) => (
              <button key={x} type="button" className={`chip${pane.compare === x ? " on" : ""}`} onClick={() => compareWith(x)}>
                {x}
              </button>
            ))}
          </div>
          <form
            className="compare-form"
            onSubmit={(e) => {
              e.preventDefault();
              const v = normSymbol(draft).replace(/[^A-Z0-9]/g, "");
              if (v && v !== own) compareWith(v);
              setDraft("");
            }}
          >
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Symbol, e.g. BONK" maxLength={15} spellCheck={false} />
          </form>
          {pane.compare && (
            <button type="button" className="menu-row" onClick={() => compareWith(undefined)}>
              <span>Stop comparing</span>
            </button>
          )}
          <p className="menu-note">Both lines become % change from the left edge of the view, so you can see which moved more.</p>
        </div>
      )}
    </div>
  );
}

/** Replay: pick a bar, then step forward with the future hidden. */
function ReplayButton({ index }: { index: number }) {
  const picking = useReplay((s) => s.picking === index);
  const running = useReplay((s) => !!s.replays[index]);
  const { setPicking, end } = useReplay.getState();
  return (
    <button
      type="button"
      className={`tool-button${picking || running ? " on" : ""}`}
      title="Bar replay: hide the future and step through the chart"
      onClick={() => (running ? end(index) : setPicking(picking ? null : index))}
    >
      {running ? "■ End replay" : picking ? "Pick a bar…" : "⟲ Replay"}
    </button>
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
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { watches, addWatches } = useWatchers();
  const { journal } = useTrading();
  const overlays = useYield((s) => s.overlays);
  const key = chartKey(pane.symbol);
  useEffect(() => publishFeed(index, feed), [index, feed]);

  // Compare overlay: Binance first; a known Solana token without a Binance market falls back on-chain.
  const [cmpOnchain, setCmpOnchain] = useState(false);
  useEffect(() => setCmpOnchain(false), [pane.compare]);
  const cmpMint = pane.compare ? knownMint(pane.compare) : undefined;
  const cmpFeed = useOptionalFeed(
    cmpOnchain && cmpMint ? onchain : binance,
    pane.compare ? (cmpOnchain && cmpMint ? cmpMint : binancePair(pane.compare)) : null,
    pane.timeframe,
  );
  const [cmpError, setCmpError] = useState<string | null>(null);
  useEffect(() => {
    setCmpError(null);
    if (!cmpFeed) return;
    const check = () => {
      if (!cmpFeed.error || isOffline()) return setCmpError(null);
      if (!cmpOnchain && cmpMint) setCmpOnchain(true);
      else setCmpError(cmpFeed.error);
    };
    check();
    return cmpFeed.subscribe(check);
  }, [cmpFeed, cmpOnchain, cmpMint]);

  // Replay: the pane shows a copy of its candles up to a cursor. A new symbol or timeframe ends it.
  const replay = useReplay((s) => s.replays[index]) as ReplayFeed | undefined;
  const picking = useReplay((s) => s.picking === index);
  useEffect(() => {
    const r = useReplay.getState().replays[index];
    if (r && (r.symbol !== feed.symbol || r.timeframe !== feed.timeframe)) useReplay.getState().end(index);
  }, [feed, index]);
  useEffect(() => {
    if (!picking) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && useReplay.getState().setPicking(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [picking]);
  const onPick = useCallback(
    (time: number) => {
      if (feed.candles.length < 40) return;
      useReplay.getState().begin(index, feed, time);
    },
    [feed, index],
  );
  const compare: CompareOverlay | null = cmpFeed && pane.compare && !replay ? { feed: cmpFeed, label: pane.compare } : null;

  useEffect(() => provider.subscribeStatus(setStatus), [provider]);
  useEffect(() => {
    setError(feed.error);
    setSavedAt(feed.savedAt);
    return feed.subscribe(() => {
      setError(feed.error);
      setSavedAt(feed.savedAt);
    });
  }, [feed]);

  // No Binance market, or Binance unreachable from this network: find the token on Solana and
  // chart its main pool instead. Typing the symbol again tries Binance first.
  // A pane saved before known mints were checked may point at a look-alike (WIF once resolved to an
  // unverified "catwifhat"): put a known symbol back on its checked mint.
  useEffect(() => {
    const known = knownMint(pane.symbol);
    if (known && pane.mint && pane.mint !== known) setPane(index, { mint: known });
  }, [pane.symbol, pane.mint, index, setPane]);

  const [fallbackFailed, setFallbackFailed] = useState(false);
  useEffect(() => {
    setFallbackFailed(false);
    // Offline, every source fails: keep the pane on its own source (and its saved candles).
    if (pane.source !== "binance" || !error || isOffline()) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Known tokens resolve locally (no lookup, no look-alikes); others ask the server, retrying a
    // rate-limited lookup a few times before saying it failed.
    const known = pane.mint ?? knownMint(pane.symbol);
    const attempt = (n: number) => {
      const viaMint = known
        ? Promise.resolve({ mint: known, error: undefined as string | undefined })
        : cachedJson<{ mint?: string; error?: string }>(`/api/resolve?query=${encodeURIComponent(pane.symbol)}`, { source: "Lookups" })
            .then((r) => r.data)
            .catch((e: unknown) => ({ mint: undefined, error: e instanceof Error ? e.message : String(e) }));
      viaMint
        .then((t) => {
          if (!live) return;
          if (t.mint) return setPane(index, { source: "onchain", mint: t.mint });
          if (t.error && /429|rate|Too many/i.test(t.error) && n < 4) timer = setTimeout(() => attempt(n + 1), 15_000 * 2 ** n);
          else setFallbackFailed(true);
        })
        .catch(() => {
          if (!live) return;
          if (n < 4) timer = setTimeout(() => attempt(n + 1), 15_000 * 2 ** n);
          else setFallbackFailed(true);
        });
    };
    attempt(0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [error, pane.source, pane.mint, pane.symbol, index, setPane]);

  // Does a trade, card or watch belong to this pane? By mint when both have one, else by symbol
  // ("Bonk" and "BONK", "$WIF" and "WIF" are the same).
  const sym = normSymbol(pane.symbol);
  const mine = (o: { symbol: string; mint?: string }) => (o.mint && pane.mint ? o.mint === pane.mint : normSymbol(o.symbol) === sym);

  const cards = useLevels((st) => st.cards);
  const card = useMemo(
    () => Object.values(cards).filter((c) => mine(c)).sort((a, b) => b.openedAt - a.openedAt)[0],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cards, sym, pane.mint],
  );
  // bumped when a drop is refused, so the line is redrawn where it was
  const [rev, setRev] = useState(0);
  const [dragNote, setDragNote] = useState<string | null>(null);
  useEffect(() => {
    if (!dragNote) return;
    const t = setTimeout(() => setDragNote(null), 3500);
    return () => clearTimeout(t);
  }, [dragNote]);

  const lines = useMemo(() => {
    const out: (ChartLine & { rev?: number })[] = [];
    for (const w of watches) {
      if (w.triggeredAt !== null || !mine(w)) continue;
      out.push({
        id: `watch:${w.id}`,
        draggable: true,
        rev,
        price: w.level,
        tone: LEVEL_TONE[w.direction],
        title: `WATCH ${w.direction === "above" ? "↑" : "↓"}${w.order ? ` ${w.order.side.toUpperCase()}` : ""}`,
      });
    }
    // The open order card's levels: drag to set them; the card follows.
    if (card) {
      const dir = card.side === "buy" ? -1 : 1;
      out.push(
        card.wrongIf
          ? { id: `card:${card.id}:wrongIf`, draggable: true, rev, price: card.wrongIf, tone: "down", title: "WRONG IF" }
          : { id: `card:${card.id}:wrongIf`, draggable: true, rev, price: card.suggestedWrongIf ?? card.entry * (1 + dir * 0.03), tone: "warn", title: "WRONG IF? drag", dotted: true },
        card.target
          ? { id: `card:${card.id}:target`, draggable: true, rev, price: card.target, tone: "up", title: "TARGET" }
          : { id: `card:${card.id}:target`, draggable: true, rev, price: card.entry * (1 - dir * 0.06), tone: "warn", title: "TARGET? drag", dotted: true },
      );
    }
    // Open trades' wrong-if levels (entries are arrows on the bars now).
    for (const e of journal.filter((x) => x.status === "filled" && x.side === "buy" && mine({ symbol: x.symbol, mint: x.mint })).slice(0, JOURNAL_LINES)) {
      if (e.invalidationPrice && !e.invalidatedAt) out.push({ price: e.invalidationPrice, tone: "down", title: "WRONG IF (open trade)", dotted: true });
    }
    // Paper yield overlays on this token: entry, and the liquidation price of any borrow.
    for (const o of overlays) {
      if (!mine(o)) continue;
      out.push({ price: o.entryPrice, tone: "accent", title: `${o.kind === "lend" ? "LENT" : "BORROW"} (paper)`, dotted: true });
      if (o.liquidationPrice) out.push({ price: o.liquidationPrice, tone: "down", title: "LIQ" });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watches, journal, overlays, sym, pane.mint, card, rev]);

  // Live lab rules on this token: where each would have changed its holding. Lab rules decide on
  // daily closes, so their changes only mean something on the 1d chart.
  const liveRules = useLab((st) => st.live);
  const myRules = useMemo(
    () => liveRules.filter((r) => mine({ symbol: r.token, mint: r.mint })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveRules, sym, pane.mint],
  );
  const [barsRev, setBarsRev] = useState(0);
  const daily = pane.timeframe === "1d";
  useEffect(() => {
    if (!daily || !myRules.length) return;
    setBarsRev((n) => n + 1);
    return feed.subscribe((ev) => ev === "history" && setBarsRev((n) => n + 1));
  }, [feed, daily, myRules.length]);
  const ruleMarkers = useMemo<TradeMarker[]>(() => {
    if (!daily) return [];
    const out: TradeMarker[] = [];
    for (const r of myRules) {
      const built = buildRule(r.spec);
      if ("error" in built) continue;
      const short = r.name.split(" (")[0]!.slice(0, 18);
      for (const c of ruleChanges(feed.candles, built.rule)) {
        out.push({ time: c.time, side: c.to > c.from ? "buy" : "sell", text: `${short} ${pct(c.to)}`, kind: "rule" });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myRules, daily, feed, barsRev]);

  const markers = useMemo<TradeMarker[]>(
    () => [
      ...journal
        .filter((e) => e.status === "filled" && mine({ symbol: e.symbol, mint: e.mint }))
        .slice(0, 60)
        .map((e) => ({
          time: Math.floor(e.at / 1000),
          side: e.side,
          text: `${e.side === "buy" ? "B" : "S"} $${e.usd < 10 ? e.usd.toFixed(2) : Math.round(e.usd)}${e.mode === "paper" ? " ·paper" : ""}`,
        })),
      ...ruleMarkers,
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [journal, sym, pane.mint, ruleMarkers],
  );

  const onLineDrag = useCallback(
    (id: string, raw: number) => {
      const price = snapPrice(raw);
      if (id.startsWith("watch:")) {
        const w = watches.find((x) => `watch:${x.id}` === id);
        const last = feed.candles[feed.candles.length - 1]?.close;
        if (!w || !last) return setRev((n) => n + 1);
        // A watch alerts when price crosses its level: the side of the price it's on sets the direction.
        addWatches([{ ...w, level: price, direction: price > last ? "above" : "below" }]);
        return;
      }
      const m = /^card:(.+):(wrongIf|target)$/.exec(id);
      if (!m) return;
      const c = useLevels.getState().cards[m[1]!];
      const kind = m[2] as "wrongIf" | "target";
      if (!c) return setRev((n) => n + 1);
      if (!sideOk(c, kind, price)) {
        setRev((n) => n + 1);
        setDragNote(
          kind === "wrongIf"
            ? `For a ${c.side}, wrong-if goes ${c.side === "buy" ? "below" : "above"} the price.`
            : `For a ${c.side}, the target goes ${c.side === "buy" ? "above" : "below"} the price.`,
        );
        return;
      }
      useLevels.getState().set(c.id, { [kind]: price });
    },
    [watches, feed, addWatches],
  );

  const label = `${pane.symbol}${onchainMode ? " · on-chain" : "/USDT"} · ${pane.timeframe}`;
  return (
    <div className={`chart-cell${active ? " active" : ""}${multi ? " multi" : ""}`} onPointerDownCapture={() => !active && setActivePane(index)}>
      <ChartPane
        feed={replay ?? feed}
        symbol={pane.symbol}
        label={replay ? `${label} · replay` : label}
        chartKey={key}
        active={active}
        lines={lines}
        studies={pane.studies}
        markers={markers}
        onLineDrag={onLineDrag}
        scale={pane.scale}
        compare={compare}
        picking={picking}
        onPick={onPick}
        style={pane.style ?? "candles"}
      />
      {dragNote && <span className="chart-drag-note">{dragNote}</span>}
      {picking && <span className="chart-pick-note">Click the bar to start from. The bars after it are hidden. Esc cancels.</span>}
      {replay && <ReplayBar index={index} replay={replay} />}
      {cmpError && pane.compare && !replay && (
        <span className="chart-drag-note">
          No candles for {pane.compare} ({cmpError}).
        </span>
      )}
      {!daily && myRules.length > 0 && !replay && (
        <button type="button" className="chart-rule-chip" onClick={() => setPane(index, { timeframe: "1d" })} title="Lab rules decide on daily closes">
          {myRules.length === 1 ? "1 live rule" : `${myRules.length} live rules`}: see 1d
        </button>
      )}
      {multi && <span className={`cell-led led ${status}`} title={`${provider.name}: ${status}`} />}
      {savedAt !== null && (
        <span className="chart-saved" title="The network is down or this source isn't answering: these are the candles saved on this device">
          {savedAt ? savedLabel(savedAt) : ""}
        </span>
      )}
      {error && savedAt === null && (pane.source === "onchain" || fallbackFailed) && (
        <p className="chart-error">
          Couldn&rsquo;t load candles for {pane.symbol} ({error}).
        </p>
      )}
    </div>
  );
}

/* The engine (Pulse) reads the candles each pane is already loading, instead of fetching twice. */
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

/** Replay controls: step back and forward, play at a few bars a second, and end. */
function ReplayBar({ index, replay }: { index: number; replay: ReplayFeed }) {
  const [, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(REPLAY_SPEEDS[0]!);
  const step = useCallback(
    (n: number) => {
      const moved = replay.step(n);
      setTick((t) => t + 1);
      return moved;
    },
    [replay],
  );
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      if (!step(1)) setPlaying(false);
    }, 1000 / speed);
    return () => clearInterval(timer);
  }, [playing, speed, step]);
  const at = new Date(replay.at * 1000);
  const when = at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="replay-bar" onPointerDown={(e) => e.stopPropagation()}>
      <span className="replay-when">
        <span className="replay-word">Replay · </span>
        <b className="num">{when}</b> · {replay.ahead} hidden
      </span>
      <button type="button" onClick={() => step(-1)} title="Back one bar" aria-label="Back one bar">
        ◀
      </button>
      <button type="button" className="on" onClick={() => setPlaying((p) => !p)} disabled={!replay.ahead} aria-label={playing ? "Pause" : "Play"}>
        {playing ? "❚❚" : "▶"}
      </button>
      <button type="button" onClick={() => step(1)} disabled={!replay.ahead} title="Forward one bar" aria-label="Forward one bar">
        ▶|
      </button>
      <div className="segmented" role="group" aria-label="Replay speed">
        {REPLAY_SPEEDS.map((x) => (
          <button key={x} type="button" className={x === speed ? "on" : ""} onClick={() => setSpeed(x)} title={`${x} bar${x > 1 ? "s" : ""} a second`}>
            {x}×
          </button>
        ))}
      </div>
      <button type="button" onClick={() => useReplay.getState().end(index)}>
        End
      </button>
    </div>
  );
}
