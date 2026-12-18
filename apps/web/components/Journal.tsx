"use client";

import { useState } from "react";
import { reviewTrade, type Verdict } from "@valine/risk";
import type { TradeReview } from "@/lib/coach/process";
import type { JournalEntry } from "@/lib/order-types";
import { useTrading } from "./trading";
import { useWatchers } from "./watchers";

const VERDICT: Record<Verdict, string> = {
  held: "Thesis holds",
  invalidated: "Invalidated",
  no_level: "No price level to check",
  no_price: "No live price",
};

/** P&L since entry and whether the "wrong if" level has been hit (sticky once seen). */
function Review({ e, mark }: { e: JournalEntry; mark: number | undefined }) {
  if (e.status !== "filled" || !e.entryPrice) return null;
  const r = reviewTrade({
    side: e.side,
    entryPrice: e.entryPrice,
    mark: mark ?? null,
    invalidationPrice: e.invalidationPrice,
    alreadyInvalidated: !!e.invalidatedAt,
  });
  const tone = r.pnlPct === null ? "" : r.pnlPct >= 0 ? "up" : "down";
  return (
    <div className="review">
      <span className="muted">entry {fmt(e.entryPrice)}</span>
      {mark !== undefined && <span className="muted">now {fmt(mark)}</span>}
      {r.pnlPct !== null && (
        <span className={tone}>
          {r.pnlPct >= 0 ? "+" : ""}
          {r.pnlPct.toFixed(2)}%{e.side === "sell" ? " (vs holding)" : ""}
        </span>
      )}
      <span className={`verdict ${r.verdict}`}>
        {VERDICT[r.verdict]}
        {r.verdict !== "no_level" && e.invalidationPrice ? ` (wrong ${e.side === "buy" ? "below" : "above"} ${fmt(e.invalidationPrice)})` : ""}
      </span>
    </div>
  );
}

/** Call 5, the trader's own review: grade the decision, not the result. */
function SelfReview({ e }: { e: JournalEntry }) {
  const { updateEntry } = useTrading();
  const [open, setOpen] = useState(false);
  const [thesis, setThesis] = useState<TradeReview["thesis"] | null>(null);
  const [followed, setFollowed] = useState<boolean | null>(null);
  const [lesson, setLesson] = useState("");
  if (e.review) {
    return (
      <p className="journal-review">
        <span className="label">Your review</span> thesis {e.review.thesis === "early" ? "too early to tell" : e.review.thesis} ·{" "}
        {e.review.followed ? "followed the plan" : "broke the plan"}
        {e.review.lesson && <> · &ldquo;{e.review.lesson}&rdquo;</>}
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" className="link journal-review-open" onClick={() => setOpen(true)}>
        Review this trade (call 5)
      </button>
    );
  }
  const ready = thesis !== null && followed !== null;
  return (
    <div className="journal-review-form">
      <span className="coach-q">Was the thesis right?</span>
      <span className="coach-seg">
        {(["right", "wrong", "early"] as const).map((t) => (
          <button key={t} type="button" className={thesis === t ? "on" : ""} onClick={() => setThesis(t)}>
            {t === "early" ? "too early" : t}
          </button>
        ))}
      </span>
      <span className="coach-q">Did you follow your plan (size, wrong-if)?</span>
      <span className="coach-seg">
        <button type="button" className={followed === true ? "on" : ""} onClick={() => setFollowed(true)}>
          yes
        </button>
        <button type="button" className={followed === false ? "on" : ""} onClick={() => setFollowed(false)}>
          no
        </button>
      </span>
      <input value={lesson} onChange={(ev) => setLesson(ev.target.value)} maxLength={200} placeholder="One lesson (optional)" />
      <button
        type="button"
        className="tool-button"
        disabled={!ready}
        onClick={() => updateEntry(e.id, { review: { thesis: thesis!, followed: followed!, lesson: lesson.trim(), at: Date.now() } })}
      >
        Save review
      </button>
      <p className="muted">Grade the decision, not the result: a loss that followed the plan is a good trade.</p>
    </div>
  );
}

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 4 : 8 });

/** The local trade journal: every confirmed order with its "why" note. */
export function Journal() {
  const { journal } = useTrading();
  const { marks } = useWatchers();
  return (
    <div className="journal">
      {journal.length === 0 ? (
        <p className="empty">Confirmed orders land here with your note on why. Saved in this browser only.</p>
      ) : (
        <ul>
          {journal.map((e) => (
            <li key={e.id} className={e.status}>
              <div className="journal-head">
                <span className={`mode ${e.mode}`}>{e.mode.toUpperCase()}</span>
                <strong>
                  {e.side === "buy" ? "Bought" : "Sold"} {e.symbol}
                </strong>
                <span>
                  {fmt(e.inAmount)} {e.input.symbol} → {fmt(e.outAmount)} {e.output.symbol}
                </span>
                <span className="muted">${e.usd.toFixed(2)}</span>
                <time className="muted" dateTime={new Date(e.at).toISOString()}>
                  {new Date(e.at).toLocaleString()}
                </time>
              </div>
              <Review e={e} mark={e.mint ? marks[e.mint] : undefined} />
              {e.why && <p className="journal-why">{e.why}</p>}
              {e.coach && (
                <p className="muted journal-coach">
                  Your calls: {e.coach.context === "smaller" ? "traded smaller" : "traded"} · {e.coach.ownThesis ? "own thesis" : "adopted thesis"} · risked{" "}
                  {e.coach.riskPct}%{e.coach.plannedUsd ? ` (plan $${e.coach.plannedUsd.toFixed(0)}, traded $${e.usd.toFixed(0)})` : ""}
                </p>
              )}
              {e.status === "filled" && e.side === "buy" && <SelfReview e={e} />}
              {e.status === "failed" && <p className="order-error">Failed: {e.error}</p>}
              {e.signature && (
                <a href={`https://solscan.io/tx/${e.signature}`} target="_blank" rel="noreferrer">
                  transaction
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
