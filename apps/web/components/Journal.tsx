"use client";

import { reviewTrade, type Verdict } from "@valine/risk";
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

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 4 : 8 });

/** The local trade journal: every confirmed order with its "why" note. */
export function Journal() {
  const { journal } = useTrading();
  const { marks } = useWatchers();
  return (
    <section className="journal">
      <h2>Journal</h2>
      {journal.length === 0 ? (
        <p className="muted">Confirmed orders land here with your note on why. Saved in this browser only.</p>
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
    </section>
  );
}
