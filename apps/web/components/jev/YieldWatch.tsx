"use client";

import { useEffect } from "react";
import { useJev, type PulseEvent } from "@/lib/jev/store";
import { refreshYieldBook, useYield, yieldBookNow } from "@/lib/yield/store";
import { yieldAlerts } from "@/lib/yield/watch";
import { notify } from "./JevEngine";

const TICK_MS = 60_000;

/**
 * Jev's watch over paper overlays: once a minute, live prices for the overlay tokens, then the
 * checks in lib/yield/watch (liquidation distance, a lend rate that halved, negative carry, market
 * closed). New alerts go to the Pulse, each key once.
 */
export function YieldWatch() {
  const count = useYield((s) => s.overlays.length);
  const enabled = useJev((s) => s.enabled);

  useEffect(() => {
    if (!count || !enabled) return;
    let live = true;
    const tick = async () => {
      const overlays = useYield.getState().overlays;
      const mints = [...new Set(overlays.map((o) => o.mint))].sort();
      if (mints.length === 0) return;
      const [prices] = await Promise.all([
        fetch(`/api/prices?mints=${mints.join(",")}`)
          .then((r) => r.json() as Promise<{ prices?: Record<string, number> }>)
          .then((d) => d.prices ?? {})
          .catch(() => ({}) as Record<string, number>),
        refreshYieldBook(),
      ]);
      if (!live) return;
      const jev = useJev.getState();
      const seen = new Set(jev.events.map((e) => e.key));
      const now = Date.now();
      const fresh: PulseEvent[] = yieldAlerts(overlays, prices, yieldBookNow(), new Date(now))
        .filter((s) => !seen.has(s.key))
        .map((s) => ({ ...s, id: `${s.key}:${now}`, at: now }));
      if (fresh.length === 0) return;
      jev.pushEvents(fresh);
      fresh.filter((e) => e.severity === "alert").forEach(notify);
    };
    void tick();
    const t = setInterval(() => void tick(), TICK_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [count, enabled]);

  return null;
}
