"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { useEffect } from "react";
import { usePulse, type PulseEvent } from "@/lib/pulse/store";
import { refreshYieldBook, useYield, yieldBookNow } from "@/lib/yield/store";
import { yieldAlerts } from "@/lib/yield/watch";
import { notify } from "./PulseEngine";

const TICK_MS = 60_000;

/**
 * Pulse's watch over paper overlays: once a minute, live prices for the overlay tokens, then the
 * checks in lib/yield/watch (liquidation distance, a lend rate that halved, negative carry, market
 * closed). New alerts go to the Pulse, each key once.
 */
export function YieldWatch() {
  const count = useYield((s) => s.overlays.length);
  const enabled = usePulse((s) => s.enabled);

  useEffect(() => {
    if (!count || !enabled) return;
    let live = true;
    const tick = async () => {
      const overlays = useYield.getState().overlays;
      const mints = [...new Set(overlays.map((o) => o.mint))].sort();
      if (mints.length === 0) return;
      const [res] = await Promise.all([
        cachedJson<{ prices?: Record<string, number> }>(`/api/prices?mints=${mints.join(",")}`, { source: "Prices" }).catch(() => null),
        refreshYieldBook(),
      ]);
      // No alerts from saved prices: liquidation distance is only judged on fresh ones.
      if (!live || !res || res.stale) return;
      const prices = res.data.prices ?? {};
      const pulse = usePulse.getState();
      const seen = new Set(pulse.events.map((e) => e.key));
      const now = Date.now();
      const fresh: PulseEvent[] = yieldAlerts(overlays, prices, yieldBookNow(), new Date(now))
        .filter((s) => !seen.has(s.key))
        .map((s) => ({ ...s, id: `${s.key}:${now}`, at: now }));
      if (fresh.length === 0) return;
      pulse.pushEvents(fresh);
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
