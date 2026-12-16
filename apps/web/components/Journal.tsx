"use client";

import { useTrading } from "./trading";

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 4 : 8 });

/** The local trade journal: every confirmed order with its "why" note. */
export function Journal() {
  const { journal } = useTrading();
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
