"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { useEffect, useRef } from "react";
import { onPaneFeeds, paneFeeds } from "@/components/chart/ChartWindow";
import { useTrading } from "@/components/trading";
import type { Prepared } from "@/components/watchers";
import type { CandleFeed } from "@/lib/chart/feed";
import { describePlan, matches, type Plan } from "@/lib/pulse/plans";
import { detect, type Signal } from "@/lib/pulse/signals";
import { currentRecords, useRecord } from "@/lib/pulse/record-store";
import { groupOf, openPaper, recordLine } from "@/lib/pulse/record";
import { usePulse, type PulseEvent } from "@/lib/pulse/store";
import type { OrderDraft } from "@/lib/order-types";
import { chartKey, describeTerminal, LAYOUT_PANES } from "@/lib/terminal/model";
import { terminalSnapshot, useTerminal } from "@/lib/terminal/store";

/** Re-read a pane at most this often; live ticks arrive several times a second. */
const THROTTLE_MS = 750;
/** The fast model speaks at most this often, and waits this long for a burst to settle. */
const NARRATE_EVERY_MS = 45_000;
const NARRATE_SETTLE_MS = 3_000;
const SEEN_LIMIT = 4_000;

interface Sub {
  feed: CandleFeed;
  off: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  last: number;
  prevClose?: number;
  /** The first read only learns what's already true (no burst of stale events on load). */
  seeded: boolean;
}

/**
 * Pulse, the System 1 layer, running in the page: it reads the candles every chart pane already
 * streams, runs the detectors on each tick, logs what's new to the Pulse, fires armed plans (an
 * order card through the usual risk checks, never a trade), and asks a fast model for a one-line
 * take on bursts that matter. Renders nothing.
 */
export function PulseEngine() {
  const { tradeContext } = useTrading();
  const tradeRef = useRef(tradeContext);
  tradeRef.current = tradeContext;

  useEffect(() => {
    const subs = new Map<number, Sub>();
    const seen = new Set<string>();
    let pendingTake: Signal[] = [];
    let takeTimer: ReturnType<typeof setTimeout> | null = null;
    let lastTake = 0;
    let disposed = false;

    const remember = (key: string) => {
      seen.add(key);
      if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value!);
    };

    function read(index: number) {
      const sub = subs.get(index);
      const pulse = usePulse.getState();
      if (!sub || disposed || !pulse.enabled) return;
      sub.timer = null;
      sub.last = Date.now();
      const { feed } = sub;
      const term = useTerminal.getState();
      const pane = term.panes[index];
      if (!pane || feed.candles.length < 3) return;
      const key = chartKey(pane.symbol);
      const signals = detect(key, feed.timeframe, feed.candles, term.drawings[key] ?? [], sub.prevClose);
      sub.prevClose = feed.candles[feed.candles.length - 1]!.close;
      const fresh = signals.filter((s) => !seen.has(s.key));
      fresh.forEach((s) => remember(s.key));
      if (!sub.seeded) {
        sub.seeded = true;
        return;
      }
      if (!fresh.length) return;

      const events: PulseEvent[] = fresh.map((s) => ({ ...s, id: `${s.key}:${Date.now()}`, at: Date.now() }));
      // The safety switch: every directional signal goes on the paper record; a kind of signal that has
      // lost on paper lately is still logged, but quietly, and says so.
      const records = currentRecords();
      const source = pane.source === "onchain" ? "onchain" : "binance";
      useRecord.getState().add(events.map((e) => openPaper(e, { source, mint: pane.mint })).filter((p): p is NonNullable<typeof p> => p !== null));
      for (const e of events) {
        if (!e.direction) continue;
        const t = records[groupOf(e)];
        e.text = `${e.text} · ${recordLine(t)}`;
        if (t?.paused) e.severity = "info";
      }
      const fired = firePlans(events, pane.mint);
      usePulse.getState().pushEvents(events);
      for (const e of events) if (e.severity === "alert" || e.planId) notify(e);
      if (fired) {
        useTerminal.getState().setActivityTab("pulse");
        useTerminal.getState().setOpen("activity", true);
      }
      queueTake(events.filter((e) => e.severity !== "info" || e.planId));
    }

    function firePlans(events: PulseEvent[], paneMint: string | undefined): boolean {
      let any = false;
      for (const plan of usePulse.getState().plans) {
        const hit = events.find((e) => matches(plan, e));
        if (!hit) continue;
        any = true;
        hit.planId = plan.id;
        hit.severity = "alert";
        const firedPlan: Plan = { ...plan, firedAt: Date.now(), firedText: hit.text, firedPrice: hit.price };
        usePulse.getState().updatePlan(plan.id, firedPlan);
        if (plan.order) void prepare(firedPlan, paneMint);
      }
      return any;
    }

    async function prepare(plan: Plan, paneMint: string | undefined) {
      const set = (p: Prepared) => usePulse.getState().setPrepared(plan.id, p);
      set({ kind: "loading" });
      try {
        let mint = plan.mint ?? paneMint;
        if (!mint) {
          const data = await cachedJson<{ mint?: string; error?: string }>(`/api/resolve?query=${encodeURIComponent(plan.symbol)}`, { source: "Lookups" })
            .then((r) => r.data)
            .catch((e: unknown) => ({ mint: undefined, error: e instanceof Error ? e.message : String(e) }));
          if (!data.mint) throw new Error(data.error ?? `Couldn't find ${plan.symbol}'s mint`);
          mint = data.mint;
          usePulse.getState().updatePlan(plan.id, { mint });
        }
        const res = await fetch("/api/order/draft", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mint, order: plan.order, trade: tradeRef.current() }),
        });
        const data = (await res.json()) as { draft?: OrderDraft; refused?: boolean; violations?: string[]; error?: string };
        set(
          data.draft
            ? { kind: "ready", draft: data.draft }
            : data.refused
              ? { kind: "refused", violations: data.violations ?? [] }
              : { kind: "error", message: data.error ?? `HTTP ${res.status}` },
        );
      } catch (e) {
        set({ kind: "error", message: e instanceof Error ? e.message : "Network error" });
      }
    }

    function queueTake(events: Signal[]) {
      if (!events.length || !usePulse.getState().narrate) return;
      pendingTake = [...events, ...pendingTake].slice(0, 12);
      if (takeTimer) return;
      const wait = Math.max(NARRATE_SETTLE_MS, lastTake + NARRATE_EVERY_MS - Date.now());
      takeTimer = setTimeout(() => void askTake(), wait);
    }

    async function askTake() {
      takeTimer = null;
      const batch = pendingTake;
      pendingTake = [];
      if (!batch.length || disposed) return;
      lastTake = Date.now();
      const pulse = usePulse.getState();
      const drawingName = (id: string) => {
        for (const list of Object.values(useTerminal.getState().drawings)) {
          const d = list.find((x) => x.id === id);
          if (d) return `${d.author === "agent" ? "the agent's" : "your"} ${d.tool}${d.text ? ` "${d.text}"` : ""}`;
        }
        return undefined;
      };
      pulse.setStatus("thinking");
      try {
        const res = await fetch("/api/pulse", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            events: batch.map((s) => `${s.symbol} ${s.timeframe} [${s.severity}] ${s.text}`),
            terminal: describeTerminal(terminalSnapshot()),
            plans: pulse.plans.filter((p) => p.firedAt === null).map((p) => describePlan(p, drawingName)),
          }),
        });
        const data = (await res.json()) as { take?: string; priority?: "low" | "watch" | "act"; model?: string };
        if (data.take) usePulse.getState().setTake({ take: data.take, priority: data.priority ?? "low", model: data.model ?? "", at: Date.now() });
      } catch {
        /* the take is a nicety; the Pulse already has the events */
      } finally {
        if (!disposed) usePulse.getState().setStatus(subs.size ? "watching" : "idle");
      }
    }

    function sync() {
      const n = LAYOUT_PANES[useTerminal.getState().layout];
      const feeds = paneFeeds();
      for (const [i, sub] of subs) {
        if (i >= n || feeds.get(i) !== sub.feed) {
          sub.off();
          if (sub.timer) clearTimeout(sub.timer);
          subs.delete(i);
        }
      }
      for (const [i, feed] of feeds) {
        if (i >= n || subs.has(i)) continue;
        const sub: Sub = { feed, off: () => {}, timer: null, last: 0, seeded: false };
        sub.off = feed.subscribe(() => {
          if (sub.timer) return;
          sub.timer = setTimeout(() => read(i), Math.max(0, sub.last + THROTTLE_MS - Date.now()));
        });
        subs.set(i, sub);
        if (feed.candles.length) read(i);
      }
      const pulse = usePulse.getState();
      if (pulse.status !== "thinking") pulse.setStatus(pulse.enabled && subs.size ? "watching" : "idle", subs.size);
      else pulse.setStatus("thinking", subs.size);
    }

    sync();
    const offFeeds = onPaneFeeds(sync);
    const offLayout = useTerminal.subscribe((s, prev) => s.layout !== prev.layout && sync());
    const offEnabled = usePulse.subscribe((s, prev) => s.enabled !== prev.enabled && sync());
    return () => {
      disposed = true;
      offFeeds();
      offLayout();
      offEnabled();
      if (takeTimer) clearTimeout(takeTimer);
      for (const sub of subs.values()) {
        sub.off();
        if (sub.timer) clearTimeout(sub.timer);
      }
    };
  }, []);

  return null;
}

export function notify(e: PulseEvent) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || !document.hidden) return;
  try {
    new Notification(`Pulse · ${e.symbol} ${e.timeframe}`, {
      body: e.planId ? `${e.text}. Your plan fired: the order card is ready to review.` : e.text,
      tag: e.key,
    });
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}
