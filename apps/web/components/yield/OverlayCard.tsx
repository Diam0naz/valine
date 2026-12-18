"use client";

import { useState } from "react";
import { overlaysFor, safeLtv, type Overlay, type OverlayKind, type YieldAsset, type YieldBook } from "@/lib/yield/model";
import { useYield, useYieldBook } from "@/lib/yield/store";
import { useTerminal } from "@/lib/terminal/store";

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(x !== 0 && Math.abs(x) < 0.01 ? 3 : 2)}%`);
const usd = (x: number | null | undefined) =>
  x === null || x === undefined ? "—" : `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })}`;

export function findAsset(book: YieldBook | null, token: string): YieldAsset | undefined {
  const t = token.trim().toUpperCase();
  return book?.assets.find((a) => a.mint === token || a.symbol.toUpperCase() === t || a.symbol.toUpperCase() === `${t}X`);
}

/**
 * The overlay ladder for one position: each rung with its yield, what you give up, the worst case
 * and what would prove it wrong. Available rungs can be simulated in paper mode; nothing is signed.
 */
export function OverlayCard({
  asset,
  book,
  positionUsd: initialUsd,
  ltv: initialLtv,
  highlight,
}: {
  asset: YieldAsset;
  book: YieldBook;
  positionUsd: number;
  ltv?: number;
  highlight?: OverlayKind;
}) {
  const [positionUsd, setPositionUsd] = useState(initialUsd);
  const suggested = safeLtv(asset);
  const [ltv, setLtv] = useState(initialLtv ?? suggested ?? 0);
  const price = book.prices[asset.mint] ?? null;
  const add = useYield((s) => s.add);
  const [simulated, setSimulated] = useState<OverlayKind | null>(null);
  if (price === null) return <p className="order-error">No live price for {asset.symbol}, so overlays can&rsquo;t be sized.</p>;
  const rungs = overlaysFor(asset, book, positionUsd, price, { ltv });

  function simulate(o: Overlay) {
    add({
      id: `y${Date.now().toString(36)}`,
      kind: o.kind,
      symbol: asset.symbol,
      mint: asset.mint,
      positionUsd,
      entryPrice: price!,
      apy: o.apy ?? 0,
      ...(o.kind === "borrow_carry" && { ltv: o.ltv, borrowUsd: o.borrowUsd, liquidationPrice: o.liquidationPrice }),
      openedAt: Date.now(),
    });
    setSimulated(o.kind);
  }

  return (
    <div className="overlay-card">
      <div className="order-head">
        <strong>Yield on {asset.symbol}</strong>
        <span className="mode paper">PAPER</span>
      </div>
      <div className="overlay-inputs">
        <label>
          Position $
          <input type="number" min={1} value={positionUsd} onChange={(e) => setPositionUsd(Math.max(1, Number(e.target.value) || 1))} />
        </label>
        {asset.usdcMaxLtv && (
          <label title={`Market max ${pct(asset.usdcMaxLtv)}, liquidation at ${pct(asset.usdcLiquidationLtv)}. Pulse suggests ${pct(suggested)}.`}>
            Borrow LTV
            <input
              type="range"
              min={0.05}
              max={asset.usdcMaxLtv}
              step={0.01}
              value={ltv}
              onChange={(e) => setLtv(Number(e.target.value))}
            />
            <span className="num">{pct(ltv)}</span>
          </label>
        )}
        <span className="muted num">
          {asset.symbol} ${price.toFixed(2)} · {book.venue} {book.marketName}
        </span>
        <button
          type="button"
          className="link"
          onClick={() => {
            const t = useTerminal.getState();
            t.showToken(t.activePane, asset.symbol, asset.mint);
          }}
        >
          Chart it
        </button>
      </div>
      <ol className="ladder">
        {rungs.map((o) => (
          <li key={o.kind} className={`rung${o.available ? "" : " off"}${highlight === o.kind ? " hi" : ""}`}>
            <div className="rung-head">
              <span className="rung-n num">{o.rung}</span>
              <strong>{o.title}</strong>
              <span className={`num rung-yield${(o.apy ?? 0) < 0 ? " down" : ""}`}>
                {o.apy === null ? "no quote" : `${pct(o.apy)} · ${usd(o.incomeUsdYear)}/yr`}
              </span>
            </div>
            <dl>
              <dt>You give up</dt>
              <dd>{o.giveUp}</dd>
              <dt>Worst case</dt>
              <dd>{o.worstCase}</dd>
              {o.kind === "borrow_carry" && o.liquidationPrice !== undefined && (
                <>
                  <dt>Loan</dt>
                  <dd className="num">
                    borrow {usd(o.borrowUsd)} · liquidation at ${o.liquidationPrice.toFixed(2)} ({pct(1 - o.liquidationPrice / price)} below)
                  </dd>
                </>
              )}
              <dt>Wrong if</dt>
              <dd>{o.wrongIf}</dd>
            </dl>
            {o.blocked && <p className="order-warning">{o.blocked}</p>}
            {o.available &&
              (simulated === o.kind ? (
                <p className="order-done">Simulated: tracking it in Yield, with Pulse watching.</p>
              ) : (
                <button type="button" className="tool-button" onClick={() => simulate(o)}>
                  Simulate in paper
                </button>
              ))}
          </li>
        ))}
      </ol>
      <p className="fine muted">
        Rates are live from {book.venue}, {new Date(book.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Valine
        doesn&rsquo;t open overlays on-chain yet: paper only. xStocks aren&rsquo;t available to US persons and some other
        jurisdictions.
      </p>
    </div>
  );
}

/** For the chat: looks up the token in the live book, then renders the card. */
export function OverlayCardFor({ token, positionUsd, ltv, highlight }: { token: string; positionUsd: number; ltv?: number; highlight?: OverlayKind }) {
  const { book, error } = useYieldBook();
  if (!book) return <p className="muted">{error ? `Yield rates unavailable (${error}).` : "Loading yield rates…"}</p>;
  const asset = findAsset(book, token);
  if (!asset) return <p className="muted">{token} isn&rsquo;t in the {book.marketName}.</p>;
  return <OverlayCard asset={asset} book={book} positionUsd={positionUsd} ltv={ltv} highlight={highlight} />;
}
