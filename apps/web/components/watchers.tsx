"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { crossed, reviewTrade } from "@valine/risk";
import type { OrderDraft, Watch } from "@/lib/order-types";
import { useTrading } from "./trading";

/**
 * Price watchers, after the price alerts in the attention-fi trading terminal: each fires once when
 * the token's USD price crosses its level. Prices come from Jupiter (via /api/prices) so any Solana
 * token works, not only Binance pairs. A watch with an order gets a preview card when it fires; the
 * user still confirms (and, live, signs). Everything runs in this browser while the app is open.
 */

const WATCHES_KEY = "valine.watches.v1";
const POLL_MS = 20_000;
const MAX_WATCHES = 25;

export type Prepared =
  | { kind: "loading" }
  | { kind: "ready"; draft: OrderDraft }
  | { kind: "refused"; violations: string[] }
  | { kind: "error"; message: string };

interface Watchers {
  watches: Watch[];
  addWatches: (w: Watch[]) => void;
  removeWatch: (id: string) => void;
  /** Latest USD price per mint, for watched tokens and journal trades. */
  marks: Record<string, number>;
  marksAt: number | null;
  /** Order cards prepared by fired watches, by watch id. In memory only. */
  prepared: Record<string, Prepared>;
  prepare: (w: Watch) => void;
  /** Most recent fire, for the toast. */
  lastFired: Watch | null;
  ackFired: () => void;
}

const Ctx = createContext<Watchers | null>(null);

export function useWatchers(): Watchers {
  const w = useContext(Ctx);
  if (!w) throw new Error("useWatchers must be used inside <WatchersProvider>");
  return w;
}

function fmtUsd(n: number): string {
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 2 : 6 })}`;
}

function notify(w: Watch, price: number) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    new Notification(`${w.symbol} ${w.direction === "above" ? "rose to" : "fell to"} ${fmtUsd(price)}`, {
      body: w.order ? "Your order card is ready in Valine to review." : w.note || `Crossed ${w.direction} ${fmtUsd(w.level)}`,
      tag: w.id,
    });
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

export function WatchersProvider({ children }: { children: ReactNode }) {
  const trading = useTrading();
  const [watches, setWatches] = useState<Watch[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [marks, setMarks] = useState<Record<string, number>>({});
  const [marksAt, setMarksAt] = useState<number | null>(null);
  const [prepared, setPrepared] = useState<Record<string, Prepared>>({});
  const [lastFired, setLastFired] = useState<Watch | null>(null);
  const watchesRef = useRef<Watch[]>([]);
  watchesRef.current = watches;

  useEffect(() => {
    try {
      const raw = localStorage.getItem(WATCHES_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setWatches(Array.isArray(parsed) ? (parsed as Watch[]) : []);
    } catch {
      setWatches([]);
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) localStorage.setItem(WATCHES_KEY, JSON.stringify(watches));
  }, [watches, loaded]);

  const addWatches = useCallback((ws: Watch[]) => {
    if (ws.length === 0) return;
    setWatches((cur) => [...ws, ...cur.filter((c) => !ws.some((w) => w.id === c.id))].slice(0, MAX_WATCHES));
  }, []);
  const removeWatch = useCallback((id: string) => {
    setWatches((cur) => cur.filter((w) => w.id !== id));
    setPrepared(({ [id]: _, ...rest }) => rest);
  }, []);

  const tradeContextRef = useRef(trading.tradeContext);
  tradeContextRef.current = trading.tradeContext;

  const prepare = useCallback((w: Watch) => {
    if (!w.order) return;
    setPrepared((p) => ({ ...p, [w.id]: { kind: "loading" } }));
    fetch("/api/order/draft", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mint: w.mint, order: w.order, trade: tradeContextRef.current() }),
    })
      .then(async (res) => {
        const data = (await res.json()) as { draft?: OrderDraft; refused?: boolean; violations?: string[]; error?: string };
        const next: Prepared = data.draft
          ? { kind: "ready", draft: data.draft }
          : data.refused
            ? { kind: "refused", violations: data.violations ?? [] }
            : { kind: "error", message: data.error ?? `HTTP ${res.status}` };
        setPrepared((p) => ({ ...p, [w.id]: next }));
      })
      .catch((e: unknown) =>
        setPrepared((p) => ({ ...p, [w.id]: { kind: "error", message: e instanceof Error ? e.message : "Network error" } })),
      );
  }, []);

  // Mints that need a price: pending watches, and journal trades with an entry price (for the review).
  const journalMints = useMemo(
    () => trading.journal.filter((e) => e.status === "filled" && e.mint && e.entryPrice).map((e) => e.mint!),
    [trading.journal],
  );
  const mints = useMemo(() => {
    const set = new Set<string>(journalMints);
    for (const w of watches) if (w.triggeredAt === null) set.add(w.mint);
    return [...set].slice(0, 50).sort();
  }, [watches, journalMints]);
  const mintsKey = mints.join(",");

  const { journal, updateEntry } = trading;
  const journalRef = useRef(journal);
  journalRef.current = journal;

  useEffect(() => {
    if (!loaded || mintsKey === "") return;
    let cancelled = false;

    async function poll() {
      try {
        const r = await cachedJson<{ prices: Record<string, number>; at: number }>(`/api/prices?mints=${mintsKey}`, { source: "Prices" });
        const { prices, at } = r.data;
        if (cancelled) return;
        setMarks((m) => ({ ...m, ...prices }));
        setMarksAt(at);
        // Saved prices are for display only: a watch never fires on an old price.
        if (r.stale) return;

        // Fire watches whose level was crossed (once each).
        const fired: Watch[] = [];
        for (const w of watchesRef.current) {
          const price = prices[w.mint];
          if (w.triggeredAt === null && price !== undefined && crossed(w.direction, w.level, price)) {
            fired.push({ ...w, triggeredAt: Date.now(), firedPrice: price });
          }
        }
        if (fired.length > 0) {
          setWatches((cur) => cur.map((w) => fired.find((f) => f.id === w.id) ?? w));
          setLastFired(fired[0]!);
          for (const f of fired) {
            notify(f, f.firedPrice!);
            prepare(f);
          }
        }

        // The journal review: remember the first time a trade's invalidation level was seen crossed.
        for (const e of journalRef.current) {
          if (!e.mint || !e.entryPrice || e.invalidatedAt) continue;
          const price = prices[e.mint];
          if (price === undefined) continue;
          const r = reviewTrade({ side: e.side, entryPrice: e.entryPrice, mark: price, invalidationPrice: e.invalidationPrice });
          if (r.verdict === "invalidated") updateEntry(e.id, { invalidatedAt: Date.now() });
        }
      } catch {
        /* offline: the next poll retries */
      }
    }

    void poll();
    const id = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [loaded, mintsKey, prepare, updateEntry]);

  const ackFired = useCallback(() => setLastFired(null), []);

  const value: Watchers = { watches, addWatches, removeWatch, marks, marksAt, prepared, prepare, lastFired, ackFired };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Fired-watch toast, after the terminal's AlertToast. Auto-dismisses after eight seconds. */
export function WatchToast() {
  const { lastFired, ackFired } = useWatchers();
  useEffect(() => {
    if (!lastFired) return;
    const t = setTimeout(ackFired, 8000);
    return () => clearTimeout(t);
  }, [lastFired, ackFired]);
  if (!lastFired) return null;
  const up = lastFired.direction === "above";
  return (
    <div className="toast" role="status">
      <span className={`led ${up ? "up" : "down"}`} />
      <div>
        <strong>
          {lastFired.symbol} {up ? "rose to" : "fell to"} {fmtUsd(lastFired.firedPrice ?? lastFired.level)}
        </strong>
        <small>{lastFired.order ? "Your order card is ready under Watchers." : lastFired.note || "Price watch fired"}</small>
      </div>
      <button type="button" onClick={ackFired} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
