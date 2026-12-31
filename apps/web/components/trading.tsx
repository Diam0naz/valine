"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import {
  DEFAULT_RISK,
  LADDER,
  closedTrades,
  drawdownOf,
  ladderSettings,
  ladderStatus,
  normalizeSettings,
  parseStep,
  priceOf,
  startOfDay,
  type DayPnl,
  type Drawdown,
  type LadderStatus,
  type LadderStep,
  type RiskSettings,
} from "@valine/risk";
import { fillsOf, mintsBoughtSince, todayPnl } from "@/lib/journal";
import type { JournalDigest, JournalEntry, TradeContext } from "@/lib/order-types";
import { tradesArePaper, type Cluster } from "@/lib/network";
import { useNetwork } from "@/lib/network-store";

/**
 * Client-side trading state: risk settings, paper/live mode, the local trade journal
 * and the connected wallet's value on the chosen network. Saved in localStorage for now.
 * On Devnet every order is paper, whatever the go-live step: live swaps run on Mainnet only.
 */

type Mode = "paper" | "live";
interface DrawdownMark {
  /** when the drawdown count last restarted (ms): the start, or the user's last resume */
  since: number;
  /** best P&L seen since then, micro-dollars (integer string) */
  peak: string;
}

interface Settings {
  risk: RiskSettings;
  /** Go-live ladder step: 0 paper (the default), 1 live at a tenth of the limits, 2 live at full limits. */
  step: LadderStep;
  /** When the current step began (ms); live results are judged for drift from here. */
  stepSince: number;
  /** Pulse's MEV guard: cap slippage at what the quote needs. On by default. */
  mevGuard: boolean;
  /** The kill switch: every order is refused while it's on. */
  killSwitch: boolean;
  drawdown: Record<Mode, DrawdownMark>;
}

/** What the app reads: the stored settings plus paper (step 0, or any step while on Devnet). */
type SettingsView = Settings & { paper: boolean };

const SETTINGS_KEY = "valine.settings.v1";
const JOURNAL_KEY = "valine.journal.v1";
const FRESH_DRAWDOWN: Record<Mode, DrawdownMark> = { paper: { since: 0, peak: "0" }, live: { since: 0, peak: "0" } };
const DEFAULT_SETTINGS: Settings = { risk: DEFAULT_RISK, step: 0, stepSince: 0, mevGuard: true, killSwitch: false, drawdown: FRESH_DRAWDOWN };

/** Stored settings, including ones saved before the ladder (`paper: false` becomes the small live step). */
function parseSettings(s: Record<string, unknown>): Settings {
  const dd = (s.drawdown ?? {}) as Partial<Record<Mode, Partial<DrawdownMark>>>;
  const mark = (m?: Partial<DrawdownMark>): DrawdownMark => ({
    since: typeof m?.since === "number" && Number.isFinite(m.since) ? m.since : 0,
    peak: typeof m?.peak === "string" && /^\d{1,20}$/.test(m.peak) ? m.peak : "0",
  });
  return {
    risk: normalizeSettings(s.risk),
    step: "step" in s ? parseStep(s.step) : s.paper === false ? 1 : 0,
    stepSince: typeof s.stepSince === "number" && Number.isFinite(s.stepSince) ? s.stepSince : 0,
    mevGuard: s.mevGuard !== false,
    killSwitch: s.killSwitch === true,
    drawdown: { paper: mark(dd.paper), live: mark(dd.live) },
  };
}

interface Trading {
  settings: SettingsView;
  setRisk: (risk: Partial<RiskSettings>) => void;
  resetRisk: () => void;
  /** Move on the go-live ladder. The UI asks the user first; nothing calls this to step up on its own. */
  setStep: (step: LadderStep) => void;
  setMevGuard: (on: boolean) => void;
  setKillSwitch: (on: boolean) => void;
  /** Restart the drawdown count from now, in the current mode: the user's own call after a stop. */
  resumeDrawdown: () => void;
  /** The limits the current step trades at (a tenth of the user's at the small live step). */
  limits: RiskSettings;
  /** How far this mode is below its best point since the last resume. */
  drawdown: Drawdown;
  ladder: LadderStatus;
  /** Why the app last stepped down by itself, if it did. */
  ladderNote: string | null;
  journal: JournalEntry[];
  addEntry: (e: JournalEntry) => void;
  updateEntry: (id: string, patch: Partial<JournalEntry>) => void;
  /** Recent filled trades with an entry price, for the chat's review_trades tool. */
  journalDigest: () => JournalDigest[];
  /** Today's P&L in the current mode: what the daily loss cap counts (integer micro-dollars). */
  today: DayPnl;
  walletUsd: number | null;
  refreshWallet: () => void;
  /** The network the wallet and balances are on. */
  cluster: Cluster;
  /** What chat and order requests send to the server. */
  tradeContext: () => TradeContext;
}

const Ctx = createContext<Trading | null>(null);

export function useTrading(): Trading {
  const t = useContext(Ctx);
  if (!t) throw new Error("useTrading must be used inside <TradingProvider>");
  return t;
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function TradingProvider({ children }: { children: ReactNode }) {
  const { publicKey } = useWallet();
  const cluster = useNetwork((s) => s.cluster);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [walletUsd, setWalletUsd] = useState<number | null>(null);
  const [walletTick, setWalletTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // Read storage after mount so server and client render the same first frame.
  useEffect(() => {
    setSettings(parseSettings(load<Record<string, unknown>>(SETTINGS_KEY, {})));
    const j = load<unknown>(JOURNAL_KEY, []);
    setJournal(Array.isArray(j) ? (j as JournalEntry[]) : []);
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings, loaded]);
  useEffect(() => {
    if (loaded) localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal));
  }, [journal, loaded]);

  // The daily loss cap resets at local midnight; re-evaluate once a minute.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const address = publicKey?.toBase58() ?? null;
  useEffect(() => {
    if (!address) {
      setWalletUsd(null);
      return;
    }
    let cancelled = false;
    cachedJson<{ usd?: number }>(`/api/wallet?address=${address}&cluster=${cluster}`, { source: "Wallet" })
      .then((r) => !cancelled && setWalletUsd(typeof r.data.usd === "number" ? r.data.usd : null))
      .catch(() => !cancelled && setWalletUsd(null));
    return () => {
      cancelled = true;
    };
  }, [address, walletTick, cluster]);

  // Mirrors the journal synchronously, so back-to-back confirms each see the earlier fill.
  const journalRef = useRef<JournalEntry[]>([]);
  journalRef.current = journal;
  const paper = tradesArePaper(settings.step, cluster);
  const mode: Mode = paper ? "paper" : "live";
  const ddMark = settings.drawdown[mode];

  // Prices for what was bought today and since the drawdown count began: the open part of today's
  // loss and of the drawdown. Once a minute. At most 50 tokens (the price API's limit), newest first.
  const [marks, setMarks] = useState<Record<string, number>>({});
  const todayMints = mintsBoughtSince(journal, mode, Math.min(startOfDay(now, new Date(now).getTimezoneOffset()), ddMark.since)).slice(0, 50).sort().join(",");
  useEffect(() => {
    if (!todayMints) return setMarks({});
    let live = true;
    const load = () =>
      cachedJson<{ prices?: Record<string, number> }>(`/api/prices?mints=${todayMints}`, { source: "Prices" })
        .then((r) => live && r.data.prices && setMarks(r.data.prices))
        .catch(() => {});
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [todayMints]);
  const marksRef = useRef(marks);
  marksRef.current = marks;
  const today = todayPnl(journal, mode, marks, now);
  const intMarks = Object.fromEntries(Object.entries(marks).filter(([, p]) => p > 0).map(([m, p]) => [m, priceOf(p)]));
  const drawdown = drawdownOf(fillsOf(journal, mode), intMarks, ddMark.since, BigInt(ddMark.peak));
  const limits = ladderSettings(settings.risk, settings.step);
  const paperFills = fillsOf(journal, "paper");
  const paperClosed = closedTrades(paperFills);
  const liveClosed = closedTrades(fillsOf(journal, "live"), settings.stepSince);
  const ladder = ladderStatus(settings.step, {
    paperTrades: journal.filter((e) => e.mode === "paper" && e.status === "filled").length,
    paperClosed: paperClosed.length,
    paperWins: paperClosed.filter((c) => c.pnl > 0n).length,
    liveClosed: liveClosed.length,
    liveWins: liveClosed.filter((c) => c.pnl > 0n).length,
  });
  const [ladderNote, setLadderNote] = useState<string | null>(null);

  // Keep the best P&L seen, so an open gain that's given back counts toward the drawdown.
  const peakNow = drawdown.peak.toString();
  useEffect(() => {
    if (!loaded || peakNow === ddMark.peak || BigInt(peakNow) <= BigInt(ddMark.peak)) return;
    setSettings((s) => ({ ...s, drawdown: { ...s.drawdown, [mode]: { ...s.drawdown[mode], peak: peakNow } } }));
  }, [loaded, peakNow, ddMark.peak, mode]);

  // Stepping down is safe, so the app does it by itself when live results drift below paper.
  // Stepping up never happens here: it waits for the user's confirmation in Settings.
  useEffect(() => {
    if (!loaded || !ladder.drift || settings.step === 0) return;
    const down = (settings.step - 1) as LadderStep;
    setSettings((s) => ({ ...s, step: down, stepSince: Date.now() }));
    setLadderNote(`Your live win rate drifted below your paper record, so Valine stepped down to "${LADDER[down].name}".`);
  }, [loaded, ladder.drift, settings.step]);

  const setRisk = useCallback(
    (risk: Partial<RiskSettings>) => setSettings((s) => ({ ...s, risk: normalizeSettings({ ...s.risk, ...risk }) })),
    [],
  );
  const resetRisk = useCallback(() => setSettings((s) => ({ ...s, risk: DEFAULT_RISK })), []);
  const setStep = useCallback((step: LadderStep) => {
    setLadderNote(null);
    setSettings((s) => (s.step === step ? s : { ...s, step, stepSince: Date.now() }));
  }, []);
  const setMevGuard = useCallback((mevGuard: boolean) => setSettings((s) => ({ ...s, mevGuard })), []);
  const setKillSwitch = useCallback((killSwitch: boolean) => setSettings((s) => ({ ...s, killSwitch })), []);
  const resumeDrawdown = useCallback(
    () => setSettings((s) => {
      const m: Mode = tradesArePaper(s.step, cluster) ? "paper" : "live";
      return { ...s, drawdown: { ...s.drawdown, [m]: { since: Date.now(), peak: "0" } } };
    }),
    [cluster],
  );
  const addEntry = useCallback((e: JournalEntry) => {
    journalRef.current = [e, ...journalRef.current].slice(0, 500);
    setJournal(journalRef.current);
  }, []);
  const updateEntry = useCallback((id: string, patch: Partial<JournalEntry>) => {
    journalRef.current = journalRef.current.map((e) => (e.id === id ? { ...e, ...patch } : e));
    setJournal(journalRef.current);
  }, []);
  const journalDigest = useCallback(
    (): JournalDigest[] =>
      journalRef.current
        .filter((e) => e.status === "filled" && e.mint && e.entryPrice)
        .slice(0, 30)
        .map((e) => ({
          symbol: e.symbol,
          mint: e.mint!,
          side: e.side,
          entryPrice: e.entryPrice!,
          usd: e.usd,
          at: e.at,
          mode: e.mode,
          thesis: e.thesis,
          invalidation: e.invalidation,
          invalidationPrice: e.invalidationPrice ?? null,
          invalidated: !!e.invalidatedAt,
        })),
    [],
  );
  const refreshWallet = useCallback(() => setWalletTick((t) => t + 1), []);

  const tradeContext = useCallback((): TradeContext => {
    const m: Mode = tradesArePaper(settings.step, cluster) ? "paper" : "live";
    const dm = settings.drawdown[m];
    const im = Object.fromEntries(Object.entries(marksRef.current).filter(([, p]) => p > 0).map(([k, p]) => [k, priceOf(p)]));
    return {
      // The user's own limits and step: the server scales them by the step itself.
      settings: settings.risk,
      step: settings.step,
      killSwitch: settings.killSwitch,
      drawdownMicros: drawdownOf(fillsOf(journalRef.current, m), im, dm.since, BigInt(dm.peak)).drawdown.toString(),
      lossTodayMicros: todayPnl(journalRef.current, m, marksRef.current, Date.now()).loss.toString(),
      walletUsd,
      taker: address,
      paper: tradesArePaper(settings.step, cluster),
      mevGuard: settings.mevGuard,
    };
  }, [settings, walletUsd, address, cluster]);

  const value: Trading = {
    settings: { ...settings, paper },
    setRisk,
    resetRisk,
    setStep,
    setMevGuard,
    setKillSwitch,
    resumeDrawdown,
    limits,
    drawdown,
    ladder,
    ladderNote,
    journal,
    addEntry,
    updateEntry,
    journalDigest,
    today,
    walletUsd,
    refreshWallet,
    cluster,
    tradeContext,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
