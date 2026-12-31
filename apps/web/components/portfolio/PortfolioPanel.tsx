"use client";

import { useMemo } from "react";
import {
  BUCKETS,
  BUCKET_LABEL,
  PRESETS,
  allocate,
  bucketOf,
  exitPlan,
  rebalancePlan,
  type Bucket,
  type ProtectSettings,
} from "@/lib/portfolio/model";
import { usePortfolio } from "@/lib/portfolio/store";
import { useTerminal } from "@/lib/terminal/store";
import { useYieldBook } from "@/lib/yield/store";
import { useTrading } from "../trading";
import { ask } from "../Chat";
import { BatchCard } from "./BatchCard";
import { AccountBar } from "./AccountBar";

const usd = (x: number) => `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })}`;
const EXIT_SHARES = [25, 50, 100];

/**
 * The portfolio: the network (Devnet or Mainnet) and both accounts up top, then what the chosen
 * account holds by bucket against your targets, one-tap moves to USDC, a rebalance plan, and Pulse's
 * protection (drawdown, crash, big-loss alerts that pre-build the exit). Every plan is a batch you
 * review and sign; nothing sells on its own. Devnet test tokens can be watched but not moved.
 */
export function PortfolioPanel() {
  const snap = usePortfolio((s) => s.snapshot);
  const value = usePortfolio((s) => s.value);
  const targets = usePortfolio((s) => s.targets);
  const preset = usePortfolio((s) => s.preset);
  const setPreset = usePortfolio((s) => s.setPreset);
  const setTargets = usePortfolio((s) => s.setTargets);
  const protect = usePortfolio((s) => s.protect);
  const setProtect = usePortfolio((s) => s.setProtect);
  const protectOn = usePortfolio((s) => s.protectOn);
  const setProtectOn = usePortfolio((s) => s.setProtectOn);
  const dangers = usePortfolio((s) => s.dangers);
  const pending = usePortfolio((s) => s.pending);
  const setPending = usePortfolio((s) => s.setPending);
  const { settings } = useTrading();
  const { book } = useYieldBook();
  const stockMints = useMemo(() => new Set(book?.assets.map((a) => a.mint) ?? []), [book]);

  if (!snap)
    return (
      <div className="portfolio">
        <AccountBar />
        <p className="empty">Reading your portfolio…</p>
      </div>
    );
  // Devnet test tokens have no market: they can be watched, but exits and rebalances can't swap them.
  const frozen = snap.source === "wallet" && snap.cluster === "devnet";
  const alloc = allocate(snap.holdings, stockMints);
  const day = value.filter((v) => snap.at - v.at <= 24 * 3_600_000);
  const peak = Math.max(snap.total, ...day.map((v) => v.usd));
  const first = day[0]?.usd;
  const change = first ? (snap.total / first - 1) * 100 : null;
  const dd = peak > 0 ? (1 - snap.total / peak) * 100 : 0;
  const sum = BUCKETS.reduce((s, b) => s + targets[b], 0);

  return (
    <div className="portfolio">
      <AccountBar />
      <div className="pf-head">
        <div>
          <span className="label">{snap.source === "wallet" ? `Wallet on ${snap.cluster === "devnet" ? "Devnet" : "Mainnet"}` : "Paper positions"}</span>
          <div className="pf-total num">{usd(snap.total)}</div>
          <span className="muted num">
            {change !== null && <span className={change >= 0 ? "up" : "down"}>{change >= 0 ? "+" : ""}{change.toFixed(2)}% 24h</span>}
            {dd > 0.5 && <span className="down"> · {dd.toFixed(1)}% off peak</span>}
          </span>
        </div>
        <Spark values={value.map((v) => v.usd)} />
        <div className="pf-save">
          <span className="label">Move to USDC</span>
          <div className="pf-save-row">
            {EXIT_SHARES.map((p) => (
              <button
                key={p}
                type="button"
                className={`save-btn${p === 100 ? " all" : ""}`}
                disabled={frozen || alloc.total - alloc.byBucket.stable.usd < 1}
                title={frozen ? "Devnet test tokens can't be swapped" : undefined}
                onClick={() => setPending({ ...exitPlan(snap.holdings, p), why: `You asked to move ${p}% of every position to USDC.`, at: Date.now() })}
              >
                {p}%
              </button>
            ))}
          </div>
        </div>
      </div>
      {snap.source === "paper" && (
        <p className="muted pf-note">Your paper positions, built from paper fills. Exits and rebalances here record paper fills too.</p>
      )}
      {frozen && <p className="muted pf-note">Devnet holdings are test tokens: Pulse watches them for practice, but exits and rebalances are off here.</p>}

      {dangers.length > 0 && (
        <ul className="pf-dangers">
          {dangers.map((d) => (
            <li key={d.key} className={d.severity}>
              <span className={`led ${d.severity === "alert" ? "down" : "armed"}`} /> {d.text}
            </li>
          ))}
        </ul>
      )}

      {pending && (
        <BatchCard
          key={pending.at}
          plan={pending}
          title={pending.kind === "exit" ? "Protective exit to USDC" : "Rebalance"}
          why={pending.why}
          onClose={() => setPending(null)}
        />
      )}

      <section className="pf-section">
        <div className="pf-section-head">
          <span className="label">Allocation vs target</span>
          <select value={preset} onChange={(e) => e.target.value !== "custom" && setPreset(e.target.value as keyof typeof PRESETS)}>
            <option value="defensive">Defensive</option>
            <option value="balanced">Balanced</option>
            <option value="aggressive">Aggressive</option>
            {preset === "custom" && <option value="custom">Custom</option>}
          </select>
          <button
            type="button"
            className="tool-button"
            disabled={frozen || Math.abs(sum - 100) > 0.5}
            onClick={() => {
              const p = rebalancePlan(snap.holdings, targets, { stockMints });
              setPending({ ...p, why: `Back to your ${preset} targets.`, at: Date.now() });
            }}
          >
            Rebalance
          </button>
        </div>
        <ul className="pf-buckets">
          {BUCKETS.map((b) => (
            <BucketRow key={b} bucket={b} pct={alloc.byBucket[b].pct} usdValue={alloc.byBucket[b].usd} target={targets[b]} onTarget={(t) => setTargets({ ...targets, [b]: t })} />
          ))}
        </ul>
        {Math.abs(sum - 100) > 0.5 && <p className="order-warning">Targets add up to {sum}%: make them 100%.</p>}
      </section>

      <section className="pf-section">
        <div className="pf-section-head">
          <span className="label">Pulse protection</span>
          <label className="pf-toggle">
            <input type="checkbox" checked={protectOn} onChange={(e) => setProtectOn(e.target.checked)} /> {protectOn ? "watching" : "off"}
          </label>
        </div>
        <div className="pf-protect">
          <Num label="Drawdown from 24h peak" k="drawdownPct" v={protect} set={setProtect} />
          <Num label="Crash within 1h (you or SOL)" k="crashPct" v={protect} set={setProtect} />
          <Num label="Position below entry" k="positionLossPct" v={protect} set={setProtect} />
          <Num label="Prepared exit moves" k="exitSharePct" v={protect} set={setProtect} />
        </div>
        <p className="muted pf-note">
          On a trigger Pulse alerts you and has the exit quoted-ready here; you review and sign. Exits into USDC skip your size and daily
          limits (max trade ${settings.risk.maxTradeUsd}); buys never do.
        </p>
      </section>

      <section className="pf-section">
        <span className="label">Holdings</span>
        <table className="yield-table pf-table">
          <thead>
            <tr>
              <th>Token</th>
              <th>Bucket</th>
              <th className="num">Value</th>
              <th className="num">Share</th>
              <th className="num">vs entry</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {snap.holdings.slice(0, 30).map((h) => {
              const entry = snap.entries[h.mint];
              const price = h.amount > 0 ? h.usd / h.amount : 0;
              const pnl = entry ? (price / entry - 1) * 100 : null;
              return (
                <tr key={h.mint}>
                  <td>
                    <strong>{h.symbol}</strong>
                  </td>
                  <td className="muted">{BUCKET_LABEL[bucketOf(h, stockMints)]}</td>
                  <td className="num">{usd(h.usd)}</td>
                  <td className="num">{alloc.total ? `${((h.usd / alloc.total) * 100).toFixed(1)}%` : "—"}</td>
                  <td className={`num ${pnl === null ? "muted" : pnl >= 0 ? "up" : "down"}`}>{pnl === null ? "—" : `${pnl >= 0 ? "+" : ""}${pnl.toFixed(1)}%`}</td>
                  <td>
                    <button
                      type="button"
                      className="link"
                      onClick={() => setPending({ ...exitPlan(snap.holdings, 100, { only: [h.mint] }), why: `Move all of ${h.symbol} to USDC.`, at: Date.now() })}
                      disabled={frozen || bucketOf(h) === "stable"}
                    >
                      Exit
                    </button>{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        const t = useTerminal.getState();
                        t.showToken(t.activePane, h.symbol, h.mint);
                      }}
                    >
                      Chart
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {snap.holdings.length === 0 && <p className="empty">{snap.source === "paper" ? "No paper positions yet. Confirm a paper trade from the chat or a watch." : "No priced holdings."}</p>}
        {!!snap.unpriced?.length && (
          <p className="muted pf-note">
            Also in this wallet, with no price: {snap.unpriced.slice(0, 8).map((h) => `${h.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${h.symbol}`).join(", ")}
            {snap.unpriced.length > 8 ? ` and ${snap.unpriced.length - 8} more` : ""}.
          </p>
        )}
      </section>
      <button type="button" className="tool-button pf-ask" onClick={() => ask("Review my portfolio: concentration, what's most at risk if the market drops 20%, and whether I should rebalance.")}>
        Ask for a portfolio review
      </button>
    </div>
  );
}

function BucketRow({ bucket, pct, usdValue, target, onTarget }: { bucket: Bucket; pct: number; usdValue: number; target: number; onTarget: (t: number) => void }) {
  const off = pct - target;
  return (
    <li>
      <span className="pf-bucket-name">{BUCKET_LABEL[bucket]}</span>
      <span className="pf-bar">
        <span className="pf-bar-fill" style={{ width: `${Math.min(100, pct)}%` }} />
        <span className="pf-bar-target" style={{ left: `${Math.min(100, target)}%` }} title={`target ${target}%`} />
      </span>
      <span className="num pf-bucket-pct">{pct.toFixed(0)}%</span>
      <span className={`num pf-bucket-off ${Math.abs(off) > 5 ? (off > 0 ? "down" : "up") : "muted"}`}>
        {off >= 0 ? "+" : ""}
        {off.toFixed(0)}
      </span>
      <input type="number" min={0} max={100} value={target} onChange={(e) => onTarget(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} title="Target %" />
      <span className="muted num pf-bucket-usd">{usd(usdValue)}</span>
    </li>
  );
}

function Num({ label, k, v, set }: { label: string; k: keyof ProtectSettings; v: ProtectSettings; set: (p: Partial<ProtectSettings>) => void }) {
  return (
    <label>
      <span>{label}</span>
      <span>
        <input type="number" min={1} max={100} value={v[k]} onChange={(e) => set({ [k]: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} />%
      </span>
    </label>
  );
}

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="pf-spark muted">history builds as Pulse watches</div>;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${28 - ((v - lo) / (hi - lo || 1)) * 26 - 1}`).join(" ");
  const down = values.at(-1)! < values[0]!;
  return (
    <svg className={`pf-spark ${down ? "down" : "up"}`} viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.3" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
