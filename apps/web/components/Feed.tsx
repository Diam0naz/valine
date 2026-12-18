"use client";

import { cachedJson, savedAt } from "@/lib/offline/fetch";
import { useCallback, useEffect, useState } from "react";
import { fmtCompact, fmtPercent, fmtPrice } from "@/lib/chart/format";
import type { Feed as FeedData, FeedToken } from "@/lib/feed";
import { useTerminal } from "@/lib/terminal/store";
import { ask } from "./Chat";

const REFRESH_MS = 60_000;

/**
 * The curated feed: what's moving on Solana, after a quality gate (verified or organic, real liquidity
 * and market cap), with a reason for each token and its risk flags up front. One click charts a
 * token on the active pane, adds it to the watchlist, or hands it to the chat.
 */
export function Feed() {
  const [feed, setFeed] = useState<FeedData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [staleAt, setStaleAt] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await cachedJson<FeedData>("/api/feed", { source: "Feed" });
      setFeed(r.data);
      setStaleAt(r.stale ? r.at : null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Feed unavailable");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div className="feed">
      <div className="feed-head">
        <span className="label">{feed ? `Updated ${new Date(feed.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Loading"}</span>
        {staleAt && <span className="stale-note">{savedAt(staleAt)}</span>}
        <button type="button" className="link" onClick={() => void load()} disabled={loading}>
          Refresh
        </button>
        <button
          type="button"
          className="tool-button"
          onClick={() => ask("Brief me on the curated feed: what's moving, what stands out, and what's risky. Keep it to five lines.")}
        >
          Brief me
        </button>
      </div>
      {error && !feed && <p className="empty">Couldn&rsquo;t load the feed ({error}).</p>}
      {feed?.pick && <Pick token={feed.pick} />}
      {feed?.shelves.map((s) =>
        s.tokens.length ? (
          <section key={s.id} className="shelf">
            <header className="shelf-head">
              <span className="shelf-title">{s.title}</span>
              <span className="shelf-caption">{s.caption}</span>
            </header>
            <ul>
              {s.tokens.map((t) => (
                <Row key={t.mint} token={t} />
              ))}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  );
}

function chart(t: FeedToken) {
  const s = useTerminal.getState();
  s.showToken(s.activePane, t.symbol, t.mint);
}

function Actions({ token }: { token: FeedToken }) {
  const listed = useTerminal((s) => s.watchlist.includes(token.symbol.toUpperCase()));
  return (
    <span className="feed-actions">
      <button type="button" className="link" onClick={() => chart(token)} title="Show on the active chart">
        Chart
      </button>
      <button
        type="button"
        className="link"
        disabled={listed}
        onClick={() => {
          const s = useTerminal.getState();
          s.setWatchlist([...s.watchlist, token.symbol.toUpperCase()]);
        }}
      >
        {listed ? "Listed" : "+ List"}
      </button>
      <button
        type="button"
        className="link"
        onClick={() => {
          chart(token);
          ask(`Analyse ${token.symbol} (${token.mint}) from the feed: ${token.reason}. Draw the key levels and tell me if there's a setup.`);
        }}
      >
        Ask
      </button>
    </span>
  );
}

function Change({ v }: { v: number | null }) {
  if (v === null) return <span className="muted">–</span>;
  return <span className={v >= 0 ? "up" : "down"}>{fmtPercent(v)}</span>;
}

function Icon({ token }: { token: FeedToken }) {
  return token.icon ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="feed-icon" src={token.icon} alt="" loading="lazy" />
  ) : (
    <span className="feed-icon blank">{token.symbol.slice(0, 1)}</span>
  );
}

function Pick({ token }: { token: FeedToken }) {
  return (
    <article className="feed-pick">
      <span className="label">Pulse&rsquo;s pick</span>
      <div className="pick-row">
        <Icon token={token} />
        <strong className="pick-symbol">{token.symbol}</strong>
        <span className="num">{token.price !== null ? fmtPrice(token.price) : "–"}</span>
        <span className="num">
          1h <Change v={token.change1h} />
        </span>
        <span className="num">
          24h <Change v={token.change24h} />
        </span>
      </div>
      <p className="pick-reason">{token.reason}</p>
      <div className="pick-meta num">
        <span>liq {token.liquidity !== null ? `$${fmtCompact(token.liquidity)}` : "–"}</span>
        <span>mcap {token.mcap !== null ? `$${fmtCompact(token.mcap)}` : "–"}</span>
        <span>vol {token.volume24h !== null ? `$${fmtCompact(token.volume24h)}` : "–"}</span>
      </div>
      <Actions token={token} />
    </article>
  );
}

function Row({ token }: { token: FeedToken }) {
  return (
    <li className="feed-row">
      <Icon token={token} />
      <div className="feed-main">
        <div className="feed-line">
          <strong>{token.symbol}</strong>
          {token.verified && (
            <span className="badge" title="Verified on Jupiter">
              ✓
            </span>
          )}
          <span className="num">{token.price !== null ? fmtPrice(token.price) : "–"}</span>
          <span className="num">
            <Change v={token.change1h} />
          </span>
        </div>
        <p className="feed-reason">{token.reason}</p>
        {token.flags.length > 0 && (
          <div className="flags">
            {token.flags.map((f) => (
              <span key={f} className="flag">
                {f}
              </span>
            ))}
          </div>
        )}
      </div>
      <Actions token={token} />
    </li>
  );
}
