"use client";

import { useEffect, useState } from "react";
import { MOOD_LABEL, moodOf, moodText, yearBarsFor, type MoodResult } from "@valine/mood";
import type { CandleFeed } from "@/lib/chart/feed";

/**
 * The market's mood on this chart's timeframe (trending, sideways, choppy, crash), ranked against
 * the token's own past on the bars loaded. Closed bars only; recomputed when a bar closes.
 */
export function MoodBadge({ feed }: { feed: CandleFeed }) {
  const [mood, setMood] = useState<MoodResult | null>(null);
  useEffect(() => {
    let closedCount = -1;
    const update = () => {
      const closed = feed.candles.slice(0, -1);
      if (closed.length === closedCount) return;
      closedCount = closed.length;
      setMood(moodOf(closed.map((c) => c.close), { yearBars: yearBarsFor(feed.timeframe) }));
    };
    update();
    return feed.subscribe(update);
  }, [feed]);
  if (!mood) return null;
  const pending = mood.latest.mood !== mood.mood ? ` · turning ${MOOD_LABEL[mood.latest.mood].toLowerCase()}?` : "";
  return (
    <span
      className={`chart-mood ${mood.mood}`}
      title={`Market mood on ${feed.timeframe} bars, against this token's own history (${mood.history} bars). Trend rank ${Math.round(mood.trendRank * 100)}%, volatility rank ${Math.round(mood.volRank * 100)}%. The label changes after two matching readings.`}
    >
      {moodText(mood)}
      {pending && <span className="muted">{pending}</span>}
    </span>
  );
}
