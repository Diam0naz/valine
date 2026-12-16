"use client";

import { useEffect, useState } from "react";
import { OrderCard } from "./OrderCard";
import { useWatchers, type Prepared } from "./watchers";

const usd = (n: number) => `$${n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 2 : 6 })}`;

/** Pending and fired price watches; a fired watch with an order shows its preview card here. */
export function WatchersPanel() {
  const { watches, removeWatch, marks, prepared, prepare } = useWatchers();
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("unsupported");
  useEffect(() => {
    if (typeof Notification !== "undefined") setPermission(Notification.permission);
  }, []);

  return (
    <section className="watchers">
      <div className="watchers-head">
        <h2>Watchers</h2>
        {permission === "default" && watches.length > 0 && (
          <button type="button" className="link" onClick={() => void Notification.requestPermission().then(setPermission)}>
            Turn on browser alerts
          </button>
        )}
      </div>
      {watches.length === 0 ? (
        <p className="muted">
          Ask the chat: &ldquo;Tell me if SOL drops below $180 and have a $20 buy ready.&rdquo; Watches check every 20 seconds
          while Valine is open, and never trade on their own.
        </p>
      ) : (
        <ul>
          {watches.map((w) => {
            const mark = marks[w.mint];
            const fired = w.triggeredAt !== null;
            const p: Prepared | undefined = prepared[w.id];
            return (
              <li key={w.id} className={fired ? "fired" : "pending"}>
                <div className="watch-row">
                  <span className={`led ${fired ? (w.direction === "above" ? "up" : "down") : "live"}`} />
                  <strong>{w.symbol}</strong>
                  <span>
                    {w.direction} {usd(w.level)}
                  </span>
                  {fired ? (
                    <span className="muted">
                      fired at {usd(w.firedPrice ?? w.level)}, {new Date(w.triggeredAt!).toLocaleTimeString()}
                    </span>
                  ) : (
                    <span className="muted">now {mark !== undefined ? usd(mark) : "…"}</span>
                  )}
                  {w.order && (
                    <span className="chip">
                      {w.order.side} {w.order.amountUsd ? usd(w.order.amountUsd) : `${w.order.amountTokens} ${w.symbol}`} ready
                    </span>
                  )}
                  <button type="button" className="link" onClick={() => removeWatch(w.id)}>
                    Remove
                  </button>
                </div>
                {w.note && <p className="watch-note muted">{w.note}</p>}
                {fired && w.order && (
                  <>
                    {!p && (
                      <button type="button" className="link" onClick={() => prepare(w)}>
                        Prepare the order card
                      </button>
                    )}
                    {p?.kind === "loading" && <p className="muted">Getting a quote…</p>}
                    {p?.kind === "ready" && <OrderCard draft={p.draft} />}
                    {p?.kind === "refused" && (
                      <p className="order-error">Your risk limits refused the order: {p.violations.join(" ")}</p>
                    )}
                    {p?.kind === "error" && (
                      <p className="order-error">
                        Couldn&rsquo;t prepare the order ({p.message}).{" "}
                        <button type="button" className="link" onClick={() => prepare(w)}>
                          Try again
                        </button>
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
