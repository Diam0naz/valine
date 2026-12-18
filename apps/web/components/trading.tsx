"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { DEFAULT_RISK, normalizeSettings, startOfDay, type DayPnl, type RiskSettings } from "@valine/risk";
import { mintsBoughtSince, todayPnl } from "@/lib/journal";
import type { JournalDigest, JournalEntry, TradeContext } from "@/lib/order-types";

/**
 * Client-side trading state: risk settings, paper/live mode, the local trade journal
 * and the connected wallet's mainnet value. Saved in localStorage for now.
 */

interface Settings {
  risk: RiskSettings;
  /** Paper mode: simulated fills, no signing. On by default. */
  paper: boolean;
  /** Pulse's MEV guard: cap slippage at what the quote needs. On by default. */
  mevGuard: boolean;
}

const SETTINGS_KEY = "valine.settings.v1";
const JOURNAL_KEY = "valine.journal.v1";
const DEFAULT_SETTINGS: Settings = { risk: DEFAULT_RISK, paper: true, mevGuard: true };

interface Trading {
  settings: Settings;
  setRisk: (risk: Partial<RiskSettings>) => void;
  resetRisk: () => void;
  setPaper: (paper: boolean) => void;
  setMevGuard: (on: boolean) => void;
  journal: JournalEntry[];
  addEntry: (e: JournalEntry) => void;
  updateEntry: (id: string, patch: Partial<JournalEntry>) => void;
  /** Recent filled trades with an entry price, for the chat's review_trades tool. */
  journalDigest: () => JournalDigest[];
  /** Today's P&L in the current mode: what the daily loss cap counts (integer micro-dollars). */
  today: DayPnl;
  walletUsd: number | null;
  refreshWallet: () => void;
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
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [walletUsd, setWalletUsd] = useState<number | null>(null);
  const [walletTick, setWalletTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // Read storage after mount so server and client render the same first frame.
  useEffect(() => {
    const s = load<Partial<Settings>>(SETTINGS_KEY, {});
    setSettings({ risk: normalizeSettings(s.risk), paper: s.paper !== false, mevGuard: s.mevGuard !== false });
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
    cachedJson<{ usd?: number }>(`/api/wallet?address=${address}`, { source: "Wallet" })
      .then((r) => !cancelled && setWalletUsd(typeof r.data.usd === "number" ? r.data.usd : null))
      .catch(() => !cancelled && setWalletUsd(null));
    return () => {
      cancelled = true;
    };
  }, [address, walletTick]);

  // Mirrors the journal synchronously, so back-to-back confirms each see the earlier fill.
  const journalRef = useRef<JournalEntry[]>([]);
  journalRef.current = journal;
  const mode = settings.paper ? "paper" : "live";

  // Prices for what was bought today, for the open part of today's loss. Once a minute.
  const [marks, setMarks] = useState<Record<string, number>>({});
  const todayMints = mintsBoughtSince(journal, mode, startOfDay(now, new Date(now).getTimezoneOffset())).sort().join(",");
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

  const setRisk = useCallback(
    (risk: Partial<RiskSettings>) => setSettings((s) => ({ ...s, risk: normalizeSettings({ ...s.risk, ...risk }) })),
    [],
  );
  const resetRisk = useCallback(() => setSettings((s) => ({ ...s, risk: DEFAULT_RISK })), []);
  const setPaper = useCallback((paper: boolean) => setSettings((s) => ({ ...s, paper })), []);
  const setMevGuard = useCallback((mevGuard: boolean) => setSettings((s) => ({ ...s, mevGuard })), []);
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

  const tradeContext = useCallback(
    (): TradeContext => ({
      settings: settings.risk,
      lossTodayMicros: todayPnl(journalRef.current, settings.paper ? "paper" : "live", marksRef.current, Date.now()).loss.toString(),
      walletUsd,
      taker: address,
      paper: settings.paper,
      mevGuard: settings.mevGuard,
    }),
    [settings, walletUsd, address],
  );

  const value: Trading = {
    settings,
    setRisk,
    resetRisk,
    setPaper,
    setMevGuard,
    journal,
    addEntry,
    updateEntry,
    journalDigest,
    today,
    walletUsd,
    refreshWallet,
    tradeContext,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
