"use client";

import { useEffect, useState } from "react";
import { moodOf, type MoodResult } from "@valine/mood";
import { knownMint } from "./known-tokens";

// Daily market mood for a token, for order cards: its last ~260 daily closes from /api/lab/bars,
// labelled by @valine/mood. Cached for 15 minutes per token; a daily label moves slowly.

const TTL_MS = 15 * 60_000;
const cache = new Map<string, { at: number; p: Promise<MoodResult | null> }>();

/** Well-known tokens go by symbol (Binance has years of history); everything else by its mint. */
export const moodToken = (symbol: string, mint: string) => (knownMint(symbol) === mint ? symbol.toUpperCase() : mint);

function load(token: string): Promise<MoodResult | null> {
  const hit = cache.get(token);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.p;
  const p = fetch(`/api/lab/bars?token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(20_000) })
    .then((r) => (r.ok ? (r.json() as Promise<{ bars?: { close: number }[] }>) : { bars: [] }))
    .then((d) => moodOf((d.bars ?? []).map((b) => b.close), { yearBars: 365 }));
  cache.set(token, { at: Date.now(), p });
  p.catch(() => cache.delete(token));
  return p;
}

/** The token's daily mood, or null while loading, without history, or on error. */
export function useDailyMood(token: string | null): MoodResult | null {
  const [mood, setMood] = useState<MoodResult | null>(null);
  useEffect(() => {
    if (!token) return;
    let live = true;
    load(token)
      .then((m) => live && setMood(m))
      .catch(() => live && setMood(null));
    return () => {
      live = false;
    };
  }, [token]);
  return mood;
}
