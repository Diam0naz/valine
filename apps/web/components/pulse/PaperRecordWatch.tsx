"use client";

import { useEffect } from "react";
import { settle } from "@/lib/pulse/record";
import { useRecord } from "@/lib/pulse/record-store";

const EVERY_MS = 5 * 60_000;
/** Give up on a record this long after it was due (no candles to read it from). */
const EXPIRE_S = 3 * 86_400;

/**
 * Settles Pulse's paper records: for every signal whose horizon has passed, reads the candles of its
 * market and timeframe once, and stores what following it would have made. Feeds the safety switch.
 */
export function PaperRecordWatch() {
  useEffect(() => {
    let live = true;
    const tick = async () => {
      const now = Math.floor(Date.now() / 1000);
      const due = useRecord.getState().open.filter((p) => p.due <= now);
      if (!due.length) return;
      const groups = new Map<string, typeof due>();
      for (const p of due) {
        const k = `${p.source}|${p.mint ?? p.symbol}|${p.timeframe}`;
        groups.set(k, [...(groups.get(k) ?? []), p]);
      }
      const results: Record<string, number | null> = {};
      for (const [k, ps] of groups) {
        const [source, id, tf] = k.split("|");
        const url = source === "onchain" ? `/api/candles?mint=${id}&tf=${tf}&limit=300` : `/api/candles?symbol=${id}&tf=${tf}&limit=300`;
        try {
          const r = await fetch(url);
          const d = (await r.json()) as { candles?: { time: number; close: number }[] };
          for (const p of ps) {
            const v = d.candles ? settle(p, d.candles) : null;
            if (v !== null) results[p.id] = v;
            else if (now - p.due > EXPIRE_S) results[p.id] = null;
          }
        } catch {
          for (const p of ps) if (now - p.due > EXPIRE_S) results[p.id] = null;
        }
      }
      if (live && Object.keys(results).length) useRecord.getState().resolve(results);
    };
    void tick();
    const t = setInterval(() => void tick(), EVERY_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, []);
  return null;
}
