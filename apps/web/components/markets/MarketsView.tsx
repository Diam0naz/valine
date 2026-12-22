"use client";

import { useEffect, useState } from "react";
import { ask } from "@/components/Chat";
import { fmtCompact, fmtPrice } from "@/lib/chart/format";
import {
  GAP_STATUS_LABEL,
  ISSUER_LABEL,
  ISSUERS,
  SORT_LABEL,
  SORTS,
  summarize,
  tradePrompt,
  viewRows,
  type MarketFilter,
  type MarketsBook,
  type ViewRow,
} from "@/lib/markets/model";
import { useMarkets, useMarketsBook } from "@/lib/markets/store";
import { useTerminal } from "@/lib/terminal/store";

const MIN_GAPS = [0, 0.005, 0.01, 0.02];
const pct = (x: number | null, signed = true) => (x === null ? "—" : `${signed && x > 0 ? "+" : ""}${(x * 100).toFixed(2)}%`);
const usd = (x: number | null) => (x === null ? "—" : `$${fmtCompact(x)}`);
const price = (x: number | null) => (x === null ? "—" : `$${fmtPrice(x)}`);

/**
 * Markets: Solana's tokenized stocks against the real share price. The gap is worth acting on only
 * while the real market is open and the pool is deep; outside that it's drift, and the table says so.
 * Trade only fills the chat with an order request: the order card, rails and your signature still apply.
 */
export function MarketsView() {
  const { book, error, stale, refresh } = useMarketsBook(true);
  const filter = useMarkets((s) => s.filter);
  const setFilter = useMarkets((s) => s.setFilter);
  const watchlist = useMarkets((s) => s.watchlist);
  const nowSec = useNow();

  return (
    <div className="markets">
      <div className="markets-inner">
        {!book ? (
          <p className="empty">{error ? `Markets unavailable (${error}).` : "Loading tokenized stocks from Jupiter…"}</p>
        ) : (
          <>
            <Summary book={book} nowSec={nowSec} stale={stale} onRefresh={refresh} />
            <Filters book={book} filter={filter} setFilter={setFilter} watchCount={watchlist.length} />
            <Table rows={viewRows(book, filter, watchlist, nowSec)} realPrices={book.realPrices} />
            <p className="fine">
              A token can trade away from its share, most of all while the stock market is closed, and some pools are thin. Gaps
              wider than 25% usually mean the token doesn&apos;t track one share, so they&apos;re marked &ldquo;Check ratio&rdquo; and left out of
              the counts. Issuers limit who may hold their tokens: check the issuer&apos;s terms for your country. Token data from
              Jupiter; share prices from Finnhub.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Summary({ book, nowSec, stale, onRefresh }: { book: MarketsBook; nowSec: number; stale: boolean; onRefresh: () => void }) {
  const s = summarize(book, nowSec);
  const m = book.market;
  const session = m.holiday ? `closed: ${m.holiday}` : m.open ? (m.session === "regular" ? "open" : m.session ?? "open") : "closed";
  return (
    <div className="mk-summary">
      <div className="mk-stat">
        <span className="label">US market</span>
        <span className="mk-stat-value">
          <span className={`led ${m.open && m.session === "regular" ? "live" : "armed"}`} /> {session}
        </span>
      </div>
      <div className="mk-stat">
        <span className="label">Live gaps</span>
        <span className="mk-stat-value num">
          {s.tradable}{" "}
          <span className="muted">
            (<span className="up">{s.above} above</span> · <span className="down">{s.below} below</span>)
          </span>
        </span>
      </div>
      <div className="mk-stat">
        <span className="label">Widest live gap</span>
        <span className="mk-stat-value num">
          {s.widest ? (
            <>
              {s.widest.symbol} <span className={s.widest.gap! > 0 ? "up" : "down"}>{pct(s.widest.gap)}</span>
            </>
          ) : (
            "—"
          )}
        </span>
      </div>
      <div className="mk-stat">
        <span className="label">Tokens</span>
        <span className="mk-stat-value num">
          {s.tokens} <span className="muted">· {s.priced} priced</span>
        </span>
      </div>
      <div className="mk-summary-end">
        {!book.realPrices && <span className="mk-note">Share prices are off: set FINNHUB_API_KEY to see gaps.</span>}
        {book.realPrices && book.pending > 0 && <span className="mk-note">Pricing {book.pending} more shares…</span>}
        {stale && <span className="mk-note">Showing saved data.</span>}
        <button type="button" className="link" onClick={onRefresh}>
          Refresh
        </button>
        <button type="button" className="tool-button" onClick={() => openTerminal(() => ask("Which tokenized stocks have a live gap to their real share price right now, and is any of them worth acting on? Say what would make the gap close or widen."))}>
          Ask
        </button>
      </div>
    </div>
  );
}

function Filters({
  book,
  filter: f,
  setFilter,
  watchCount,
}: {
  book: MarketsBook;
  filter: MarketFilter;
  setFilter: (p: Partial<MarketFilter>) => void;
  watchCount: number;
}) {
  const count = (pred: (r: MarketsBook["rows"][number]) => boolean) => book.rows.filter(pred).length;
  const classes: { id: MarketFilter["assetClass"]; label: string; n: number }[] = [
    { id: "all", label: "All", n: book.rows.length },
    { id: "stock", label: "Stocks", n: count((r) => r.assetClass === "stock") },
    { id: "etf", label: "ETFs", n: count((r) => r.assetClass === "etf") },
    { id: "watchlist", label: "Starred", n: watchCount },
  ];
  const issuers = ISSUERS.map((id) => ({ id, n: count((r) => r.issuer === id) })).filter((x) => x.n > 0);
  return (
    <div className="mk-filters">
      <span className="tabs" role="tablist">
        {classes.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={f.assetClass === c.id} className={`tab${f.assetClass === c.id ? " on" : ""}`} onClick={() => setFilter({ assetClass: c.id })}>
            {c.label} <span className="muted num">{c.n}</span>
          </button>
        ))}
      </span>
      <input className="mk-search" value={f.query} onChange={(e) => setFilter({ query: e.target.value })} placeholder="Search: Tesla, NVDA…" aria-label="Search tokens" />
      <label className="mk-field">
        <span className="label">Issuer</span>
        <select value={f.issuer} onChange={(e) => setFilter({ issuer: e.target.value as MarketFilter["issuer"] })}>
          <option value="all">All</option>
          {issuers.map((i) => (
            <option key={i.id} value={i.id}>
              {ISSUER_LABEL[i.id]} ({i.n})
            </option>
          ))}
        </select>
      </label>
      <label className="mk-field">
        <span className="label">Gap</span>
        <select value={f.direction} onChange={(e) => setFilter({ direction: e.target.value as MarketFilter["direction"] })}>
          <option value="any">Any</option>
          <option value="above">Token above share</option>
          <option value="below">Token below share</option>
        </select>
      </label>
      <label className="mk-field">
        <span className="label">At least</span>
        <select value={String(f.minGap)} onChange={(e) => setFilter({ minGap: Number(e.target.value) })}>
          {MIN_GAPS.map((g) => (
            <option key={g} value={String(g)}>
              {g === 0 ? "Any size" : `${(g * 100).toFixed(1)}%`}
            </option>
          ))}
        </select>
      </label>
      <label className="mk-field">
        <span className="label">Sort</span>
        <select value={f.sort} onChange={(e) => setFilter({ sort: e.target.value as MarketFilter["sort"] })}>
          {SORTS.map((s) => (
            <option key={s} value={s}>
              {SORT_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="mk-toggle">
        <input type="checkbox" checked={f.tradableOnly} onChange={(e) => setFilter({ tradableOnly: e.target.checked })} /> Live gaps only
      </label>
      <label className="mk-toggle">
        <input type="checkbox" checked={f.hideThin} onChange={(e) => setFilter({ hideThin: e.target.checked })} /> Hide pools under $25K
      </label>
    </div>
  );
}

function Table({ rows, realPrices }: { rows: ViewRow[]; realPrices: boolean }) {
  const watchlist = useMarkets((s) => s.watchlist);
  const toggleWatch = useMarkets((s) => s.toggleWatch);
  if (rows.length === 0) return <p className="empty">No token matches these filters.</p>;
  return (
    <div className="mk-table-wrap">
      <table className="mk-table">
        <thead>
          <tr>
            <th aria-label="Starred" />
            <th>Company</th>
            <th className="num">Share</th>
            <th className="num">Token</th>
            <th className="num">Gap</th>
            <th>Status</th>
            <th className="num">Token 24h</th>
            <th>Issuer</th>
            <th className="num">Liquidity</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const starred = watchlist.includes(r.mint);
            const gapShown = r.status === "check" ? null : r.gap;
            return (
              <tr key={r.mint}>
                <td>
                  <button type="button" className={`mk-star${starred ? " on" : ""}`} onClick={() => toggleWatch(r.mint)} aria-pressed={starred} aria-label={starred ? `Unstar ${r.symbol}` : `Star ${r.symbol}`}>
                    {starred ? "★" : "☆"}
                  </button>
                </td>
                <td>
                  <button type="button" className="mk-name" onClick={() => openTerminal(() => undefined, r)} title={`Chart ${r.symbol}`}>
                    <strong>{r.symbol}</strong> <span className="muted">{r.name}</span>
                  </button>
                </td>
                <td className="num">{r.ticker ? price(r.realPrice) : <span className="muted">{r.issuer === "prestocks" ? "pre-IPO" : "—"}</span>}</td>
                <td className="num">{price(r.tokenPrice)}</td>
                <td className={`num ${gapShown === null ? "" : gapShown > 0 ? "up" : "down"}`}>{realPrices ? pct(gapShown) : "—"}</td>
                <td>
                  <span className={`mk-status ${r.status}`}>{GAP_STATUS_LABEL[r.status]}</span>
                </td>
                <td className={`num ${r.token24hPct === null ? "" : r.token24hPct > 0 ? "up" : r.token24hPct < 0 ? "down" : ""}`}>
                  {r.token24hPct === null ? "—" : pct(r.token24hPct / 100)}
                </td>
                <td className="muted">{ISSUER_LABEL[r.issuer]}</td>
                <td className="num">{usd(r.liquidityUsd)}</td>
                <td>
                  <button type="button" className="tool-button" onClick={() => openTerminal(() => ask(tradePrompt(r, r.gap, r.status), false), r)}>
                    Trade
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Switch to the terminal, chart the token, open the chat, then run `then` (e.g. fill the chat box). */
function openTerminal(then: () => void, r?: Pick<ViewRow, "symbol" | "mint">) {
  const t = useTerminal.getState();
  if (r) t.showToken(t.activePane, r.symbol, r.mint);
  t.setOpen("chat", true);
  useMarkets.getState().setView("terminal");
  // The chat is always mounted under this page; give the view switch a frame before filling it.
  requestAnimationFrame(then);
}

function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}
