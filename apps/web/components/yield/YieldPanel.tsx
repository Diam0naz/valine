"use client";

import { cachedJson } from "@/lib/offline/fetch";
import { Fragment, useEffect, useState } from "react";
import { overlayPnl, safeLtv, usMarketOpen, type YieldAsset } from "@/lib/yield/model";
import { refreshYieldBook, useYield, useYieldBook } from "@/lib/yield/store";
import { useWatchers } from "../watchers";
import { useTrading } from "../trading";
import { ask } from "../Chat";
import { OverlayCard } from "./OverlayCard";
import { useWallet } from "@solana/wallet-adapter-react";

const pct = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(d)}%`);
const usd = (x: number) => `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })}`;

/**
 * The yield layer: live rates for tokenized stocks (Kamino's xStocks market), what the stocks in your
 * wallet could earn, the overlay ladder for any of them, and your paper overlays with spot P&L and
 * overlay income kept apart. Pulse watches the overlays: liquidation distance, rate drops, market hours.
 */
export function YieldPanel() {
  const { book, error } = useYieldBook();
  const [open, setOpen] = useState<string | null>(null);
  const overlays = useYield((s) => s.overlays);
  const holdings = useHoldings();
  const marketOpen = usMarketOpen(new Date());

  if (!book) return <p className="empty">{error ? `Yield rates unavailable (${error}).` : "Loading live rates from Kamino…"}</p>;
  const held = book.assets.filter((a) => holdings[a.mint]);

  return (
    <div className="yield">
      <div className="pulse-head">
        <span className={`led ${marketOpen ? "live" : "armed"}`} />
        <span className="label">
          {book.venue} {book.marketName} · US market {marketOpen ? "open" : "closed: no new borrowing"}
        </span>
        {book.usdc && (
          <span className="muted num yield-usdc">
            USDC supply {pct(book.usdc.supplyApy)} · borrow {pct(book.usdc.borrowApy)}
          </span>
        )}
        <button type="button" className="link" onClick={() => void refreshYieldBook(true)}>
          Refresh
        </button>
        <button type="button" className="tool-button" onClick={() => ask("Which yield overlay makes sense on tokenized stocks right now, and which don't? Use the live rates.")}>
          Ask
        </button>
      </div>

      {overlays.length > 0 && <PaperOverlays />}

      {held.length > 0 && (
        <section>
          <span className="label">In your wallet</span>
          <ul className="yield-held">
            {held.map((a) => (
              <li key={a.mint}>
                <strong>{a.symbol}</strong> <span className="num">{usd(holdings[a.mint]!)}</span>{" "}
                <span className="muted">could earn {usd(holdings[a.mint]! * a.supplyApy)}/yr lent ({pct(a.supplyApy)})</span>{" "}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setOpen(a.mint);
                    requestAnimationFrame(() => document.getElementById(`yield-${a.mint}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
                  }}
                >
                  Overlays
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <table className="yield-table">
        <thead>
          <tr>
            <th>Stock</th>
            <th className="num">Price</th>
            <th className="num" title="Supply APY for lending the token">Lend</th>
            <th className="num" title="Max LTV / liquidation LTV for borrowing USDC against it">USDC LTV</th>
            <th className="num" title="Pulse's suggestion: half the liquidation LTV">Safe</th>
            <th className="num" title="Supplied to the market">Supplied</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {book.assets.map((a) => (
            <Fragment key={a.mint}>
              <Row a={a} price={book.prices[a.mint]} open={open === a.mint} onToggle={() => setOpen(open === a.mint ? null : a.mint)} />
              {open === a.mint && (
                <tr className="yield-card-row">
                  <td colSpan={7}>
                    <OverlayCard asset={a} book={book} positionUsd={Math.round(holdings[a.mint] ?? 500)} />
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="fine muted">
        Honest read today: lending stock tokens pays almost nothing (few borrowers), and borrowing USDC against them costs more
        than USDC earns. Options overlays need a venue that quotes them; none is verified on Solana yet.
      </p>
    </div>
  );
}

function Row({ a, price, open, onToggle }: { a: YieldAsset; price: number | undefined; open: boolean; onToggle: () => void }) {
  return (
    <tr id={`yield-${a.mint}`} className={open ? "on" : ""}>
      <td>
        <strong>{a.symbol}</strong>
      </td>
      <td className="num">{price ? `$${price.toFixed(2)}` : "—"}</td>
      <td className={`num${a.supplyApy >= 0.01 ? " up" : ""}`}>{pct(a.supplyApy, 3)}</td>
      <td className="num">{a.usdcMaxLtv ? `${pct(a.usdcMaxLtv, 0)} / ${pct(a.usdcLiquidationLtv, 0)}` : "—"}</td>
      <td className="num">{pct(safeLtv(a), 0)}</td>
      <td className="num muted">${(a.supplyUsd / 1e6).toFixed(2)}M</td>
      <td>
        <button type="button" className="link" onClick={onToggle}>
          {open ? "Close" : "Overlays"}
        </button>
      </td>
    </tr>
  );
}

function PaperOverlays() {
  const overlays = useYield((s) => s.overlays);
  const remove = useYield((s) => s.remove);
  const { marks } = useWatchers();
  const [now, setNow] = useState(Date.now());
  const [prices, setPrices] = useState<Record<string, number>>({});
  const mints = [...new Set(overlays.map((o) => o.mint))].sort().join(",");
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!mints) return;
    let live = true;
    const load = () =>
      cachedJson<{ prices?: Record<string, number> }>(`/api/prices?mints=${mints}`, { source: "Prices" })
        .then((r) => live && r.data.prices && setPrices(r.data.prices))
        .catch(() => {});
    void load();
    const t = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [mints]);

  return (
    <section>
      <span className="label">Paper overlays</span>
      <ul className="yield-paper">
        {overlays.map((o) => {
          const mark = prices[o.mint] ?? marks[o.mint] ?? null;
          const r = overlayPnl(o, mark, now);
          const danger = r.toLiquidation !== null && r.toLiquidation < 0.15;
          return (
            <li key={o.id} className={danger ? "danger" : ""}>
              <div className="watch-row">
                <span className={`led ${danger ? "down" : "armed"}`} />
                <strong>{o.symbol}</strong>
                <span>{o.kind === "lend" ? "lent" : o.kind === "borrow_carry" ? `borrow ${pct(o.ltv ?? 0, 0)} LTV` : o.kind}</span>
                <span className="num">{usd(o.positionUsd)}</span>
                <span className="num">
                  spot {r.spot === null ? "…" : <span className={r.spot >= 0 ? "up" : "down"}>{usd(r.spot)}</span>}
                </span>
                <span className="num">
                  overlay <span className={r.income >= 0 ? "up" : "down"}>{usd(r.income)}</span>
                </span>
                {o.liquidationPrice && (
                  <span className="num">
                    liq ${o.liquidationPrice.toFixed(2)}
                    {r.toLiquidation !== null && ` (${pct(r.toLiquidation, 1)} away)`}
                  </span>
                )}
                <button type="button" className="link" onClick={() => remove(o.id)}>
                  Close
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** USD value per mint in the connected wallet, for "what your stocks could earn". */
function useHoldings(): Record<string, number> {
  const { publicKey } = useWallet();
  const { walletUsd } = useTrading();
  const [h, setH] = useState<Record<string, number>>({});
  const address = publicKey?.toBase58();
  useEffect(() => {
    if (!address) return setH({});
    let live = true;
    cachedJson<{ holdings?: { mint: string; usd: number }[] }>(`/api/wallet?address=${address}`, { source: "Wallet" })
      .then((r) => live && setH(Object.fromEntries((r.data.holdings ?? []).map((x) => [x.mint, x.usd]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [address, walletUsd]);
  return h;
}
