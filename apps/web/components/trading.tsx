"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { isExit } from "@/lib/portfolio/model";
import { DEFAULT_RISK, normalizeSettings, spentSince, startOfDay, type RiskSettings } from "@valine/risk";
import type { JournalDigest, JournalEntry, TradeContext } from "@/lib/order-types";

/**
 * Client-side trading state: risk settings, paper/live mode, the local trade journal
 * and the connected wallet's mainnet value. Saved in localStorage for now.
 */

interface Settings {
  risk: RiskSettings;
  /** Paper mode: simulated fills, no signing. On by default. */
  paper: boolean;
  /** Jev's MEV guard: cap slippage at what the quote needs. On by default. */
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
  /** USD traded today in the current mode. */
  spentToday: number;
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

  // The daily cap resets at local midnight; re-evaluate once a minute.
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
    fetch(`/api/wallet?address=${address}`)
      .then((r) => r.json() as Promise<{ usd?: number }>)
      .then((d) => !cancelled && setWalletUsd(typeof d.usd === "number" ? d.usd : null))
      .catch(() => !cancelled && setWalletUsd(null));
    return () => {
      cancelled = true;
    };
  }, [address, walletTick]);

  // Mirrors the journal synchronously, so back-to-back confirms each see the earlier fill.
  const journalRef = useRef<JournalEntry[]>([]);
  journalRef.current = journal;
  const spentFor = (entries: JournalEntry[], mode: "paper" | "live", at: number) =>
    spentSince(
      // Exits into stables don't use up the daily cap: they take risk off.
      entries.filter((e) => e.status === "filled" && e.mode === mode && !isExit(e.input.mint, e.output.mint)).map((e) => ({ at: e.at, usd: e.usd })),
      startOfDay(at, new Date(at).getTimezoneOffset()),
    );
  const spentToday = spentFor(journal, settings.paper ? "paper" : "live", now);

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
      spentTodayUsd: spentFor(journalRef.current, settings.paper ? "paper" : "live", Date.now()),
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
    spentToday,
    walletUsd,
    refreshWallet,
    tradeContext,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
