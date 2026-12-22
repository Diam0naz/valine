"use client";

import { offlineMessage } from "@/lib/offline/status";
import { useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import type { JournalEntry, OrderPreview } from "@/lib/order-types";
import { stalePrice, usdToMicros } from "@valine/risk";
import { fillUsd } from "@/lib/journal";
import { USDC_MINT, type Leg, type Plan } from "@/lib/portfolio/model";
import { useTrading } from "../trading";
import { fromBase64, toBase64 } from "../OrderCard";

type Quoted = { leg: Leg; preview?: OrderPreview; transaction?: string | null; requestId?: string; error?: string; violations?: string[] };
type LegResult = { symbol: string; side: Leg["side"]; ok: boolean; text: string };

type State =
  | { kind: "review" }
  | { kind: "working"; step: string }
  | { kind: "quoted"; phase: Leg["side"]; quotes: Quoted[] }
  | { kind: "done"; results: LegResult[]; next: boolean }
  | { kind: "error"; message: string };

const usd = (x: number) => `$${x.toLocaleString("en-US", { maximumFractionDigits: x >= 100 ? 0 : 2 })}`;
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? 4 : 8 });

/**
 * A batch of swaps from a plan: review and untick legs, quote them all, then one signature for
 * the lot (live), or simulated fills (paper). Exits into USDC skip the size and daily rails. A
 * rebalance runs sells first, then quotes the buys once the USDC has landed.
 */
export function BatchCard({ plan, title, why, onClose }: { plan: Plan; title: string; why?: string; onClose?: () => void }) {
  const trading = useTrading();
  const paper = trading.settings.paper;
  const { publicKey, signTransaction, signAllTransactions } = useWallet();
  const [picked, setPicked] = useState<boolean[]>(() => plan.legs.map(() => true));
  const [state, setState] = useState<State>({ kind: "review" });
  const [results, setResults] = useState<LegResult[]>([]);

  const chosen = plan.legs.filter((_, i) => picked[i]);
  const sells = chosen.filter((l) => l.side === "sell");
  const buys = chosen.filter((l) => l.side === "buy");

  async function quotePhase(phase: Leg["side"]) {
    const legs = phase === "sell" ? sells : buys;
    if (!legs.length) return void (phase === "sell" ? quotePhase("buy") : setState({ kind: "done", results, next: false }));
    if (!paper && (!publicKey || !signTransaction)) return setState({ kind: "error", message: "Connect a wallet that can sign, or turn paper mode on." });
    setState({ kind: "working", step: `Quoting ${legs.length} ${phase}${legs.length > 1 ? "s" : ""}…` });
    try {
      const res = await fetch("/api/order/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          // Exact raw units: the holding's own balance share for sells, USDC micro-units for buys.
          legs: legs.map((l) =>
            l.side === "sell"
              ? { inputMint: l.mint, outputMint: USDC_MINT, ...(l.amountRaw ? { amountRaw: l.amountRaw } : { amount: l.amount! }) }
              : { inputMint: USDC_MINT, outputMint: l.mint, amountRaw: usdToMicros(l.usd.toFixed(2)).toString() },
          ),
          trade: trading.tradeContext(),
        }),
      });
      const data = (await res.json()) as { legs?: ({ ok: boolean } & Omit<Quoted, "leg">)[]; error?: string };
      if (!res.ok || !data.legs) throw new Error(data.error ?? `HTTP ${res.status}`);
      setState({ kind: "quoted", phase, quotes: data.legs.map((q, i) => ({ leg: legs[i]!, ...q })) });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : "Quote failed" });
    }
  }

  function entryFor(q: Quoted, inAmount: number, outAmount: number, mode: "paper" | "live", raws: { inRaw: string; outRaw: string }, extra: Partial<JournalEntry> = {}): JournalEntry {
    const p = q.preview!;
    const qty = q.leg.side === "buy" ? outAmount : inAmount;
    return {
      id: `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: Date.now(),
      mode,
      side: q.leg.side,
      symbol: q.leg.symbol,
      input: p.input,
      output: p.output,
      inAmount,
      outAmount,
      usd: p.usd,
      ...raws,
      usdMicros: fillUsd(p, raws.inRaw, raws.outRaw, p.usdMicros),
      status: "filled",
      why: `${plan.kind === "exit" ? "Protective exit" : "Rebalance"}: ${q.leg.reason}${why ? ` (${why})` : ""}`,
      mint: q.leg.mint,
      entryPrice: qty > 0 ? p.usd / qty : undefined,
      ...extra,
    };
  }

  async function sign(phase: Leg["side"], quotes: Quoted[]) {
    const good = quotes.filter((q) => q.preview);
    // The stale-price rail: quotes older than a minute are filled by nobody, paper or live.
    const stale = good.map((q) => stalePrice(Date.now() - Date.parse(q.preview!.quotedAt))).find((m) => m !== null);
    if (stale) return setState({ kind: "error", message: `${stale} Quote the batch again.` });
    const out: LegResult[] = [...results];
    if (paper) {
      for (const q of good) {
        trading.addEntry(entryFor(q, q.preview!.inAmount, q.preview!.outAmount, "paper", { inRaw: q.preview!.amountRaw, outRaw: q.preview!.outRaw }));
        out.push({ symbol: q.leg.symbol, side: q.leg.side, ok: true, text: `${fmt(q.preview!.inAmount)} ${q.preview!.input.symbol} → ${fmt(q.preview!.outAmount)} ${q.preview!.output.symbol} (paper)` });
      }
    } else {
      try {
        const txs = good.map((q) => VersionedTransaction.deserialize(fromBase64(q.transaction!)));
        setState({ kind: "working", step: `Approve ${txs.length} transaction${txs.length > 1 ? "s" : ""} in your wallet…` });
        // One prompt for the lot when the wallet supports it.
        const signed = signAllTransactions ? await signAllTransactions(txs) : await txs.reduce<Promise<VersionedTransaction[]>>(async (acc, tx) => [...(await acc), await signTransaction!(tx)], Promise.resolve([]));
        setState({ kind: "working", step: "Sending…" });
        const sent = await Promise.all(
          signed.map(async (tx, i) => {
            const q = good[i]!;
            const r = await fetch("/api/execute", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ signedTransaction: toBase64(tx.serialize()), requestId: q.requestId, quotedAt: q.preview!.quotedAt }),
            });
            return { q, result: (await r.json()) as { status?: string; signature?: string; error?: string; totalInputAmount?: string; totalOutputAmount?: string } };
          }),
        );
        for (const { q, result } of sent) {
          const ok = result.status === "Success";
          const p = q.preview!;
          const inAmount = result.totalInputAmount ? Number(result.totalInputAmount) / 10 ** p.input.decimals : p.inAmount;
          const outAmount = result.totalOutputAmount ? Number(result.totalOutputAmount) / 10 ** p.output.decimals : p.outAmount;
          const raws = { inRaw: result.totalInputAmount ?? p.amountRaw, outRaw: result.totalOutputAmount ?? p.outRaw };
          trading.addEntry(entryFor(q, inAmount, outAmount, "live", raws, ok ? { signature: result.signature } : { status: "failed", error: result.error ?? "failed" }));
          out.push({ symbol: q.leg.symbol, side: q.leg.side, ok, text: ok ? `${fmt(inAmount)} ${p.input.symbol} → ${fmt(outAmount)} ${p.output.symbol}` : (result.error ?? "failed") });
        }
        trading.refreshWallet();
      } catch (e) {
        const msg = offlineMessage(e);
        return setState({ kind: "error", message: /reject|denied|cancel/i.test(msg) ? "You cancelled the signature. Nothing was sent." : msg });
      }
    }
    for (const q of quotes.filter((x) => !x.preview)) out.push({ symbol: q.leg.symbol, side: q.leg.side, ok: false, text: q.violations?.join(" ") || q.error || "not quoted" });
    setResults(out);
    setState({ kind: "done", results: out, next: phase === "sell" && buys.length > 0 });
  }

  const busy = state.kind === "working";
  const exit = plan.kind === "exit";
  const totalSell = sells.reduce((s, l) => s + l.usd, 0);
  const totalBuy = buys.reduce((s, l) => s + l.usd, 0);

  return (
    <div className={`order-card batch ${exit ? "sell" : "buy"}`}>
      <div className="order-head">
        <strong>{title}</strong>
        <span className={`mode ${paper ? "paper" : "live"}`}>{paper ? "PAPER" : "LIVE"}</span>
      </div>
      {why && <p className="order-warning">{why}</p>}

      {state.kind === "review" && (
        <>
          <ul className="batch-legs">
            {plan.legs.map((l, i) => (
              <li key={`${l.side}${l.mint}`}>
                <label>
                  <input type="checkbox" checked={picked[i]} onChange={(e) => setPicked((p) => p.map((x, j) => (j === i ? e.target.checked : x)))} />
                  <span className={l.side === "sell" ? "down" : "up"}>{l.side}</span> <strong>{l.symbol}</strong>{" "}
                  <span className="num">{l.side === "sell" ? `${fmt(l.amount!)} ≈ ${usd(l.usd)}` : usd(l.usd)}</span>
                </label>
                <span className="muted">{l.reason}</span>
              </li>
            ))}
          </ul>
          {plan.notes.map((n) => (
            <p key={n} className="muted batch-note">
              {n}
            </p>
          ))}
          <p className="muted batch-note">
            {sells.length > 0 && `Sell ≈ ${usd(totalSell)} into USDC${exit ? " (exits skip your size and daily loss limits)" : ""}. `}
            {buys.length > 0 && `Then buy ≈ ${usd(totalBuy)} with USDC (your limits apply). `}
            {!paper && "One wallet prompt per phase."}
          </p>
          <div className="order-actions">
            <button className="confirm" disabled={!chosen.length} onClick={() => void quotePhase("sell")}>
              Quote {chosen.length} swap{chosen.length === 1 ? "" : "s"}
            </button>
            {onClose && (
              <button className="dismiss" onClick={onClose}>
                Dismiss
              </button>
            )}
          </div>
        </>
      )}

      {busy && <p className="muted">{state.step}</p>}

      {state.kind === "quoted" && (
        <>
          <ul className="batch-legs">
            {state.quotes.map((q) => (
              <li key={`${q.leg.side}${q.leg.mint}`}>
                <span>
                  <span className={q.leg.side === "sell" ? "down" : "up"}>{q.leg.side}</span> <strong>{q.leg.symbol}</strong>{" "}
                  {q.preview ? (
                    <span className="num">
                      {fmt(q.preview.inAmount)} {q.preview.input.symbol} → {fmt(q.preview.outAmount)} {q.preview.output.symbol}
                    </span>
                  ) : (
                    <span className="warn">{q.violations?.join(" ") || q.error}</span>
                  )}
                </span>
                {q.preview && (
                  <span className="muted num">
                    impact {q.preview.priceImpactPct === null ? "—" : `${q.preview.priceImpactPct.toFixed(2)}%`}
                    {q.preview.mev && <span className={`mev-risk ${q.preview.mev.risk}`}> {q.preview.mev.risk}</span>}
                    {q.preview.riskExempt && " · exit, rails skipped"}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="order-actions">
            <button className="confirm" disabled={!state.quotes.some((q) => q.preview)} onClick={() => void sign(state.phase, state.quotes)}>
              {paper ? "Record paper fills" : `Sign ${state.quotes.filter((q) => q.preview).length} at once`}
            </button>
            <button className="dismiss" onClick={() => setState({ kind: "review" })}>
              Back
            </button>
          </div>
          <p className="fine muted">Quotes go stale in about a minute: sign promptly, or quote again.</p>
        </>
      )}

      {state.kind === "done" && (
        <>
          <ul className="batch-legs">
            {state.results.map((r, i) => (
              <li key={i} className={r.ok ? "" : "warn"}>
                <span>
                  {r.ok ? "✓" : "✗"} {r.side} <strong>{r.symbol}</strong> <span className="num">{r.text}</span>
                </span>
              </li>
            ))}
          </ul>
          {state.next ? (
            <div className="order-actions">
              <button className="confirm" onClick={() => void quotePhase("buy")}>
                Now quote the {buys.length} buy{buys.length > 1 ? "s" : ""}
              </button>
            </div>
          ) : (
            <p className="order-done">Done. Fills are in your journal.</p>
          )}
        </>
      )}

      {state.kind === "error" && (
        <>
          <p className="order-error">{state.message}</p>
          <div className="order-actions">
            <button className="dismiss" onClick={() => setState({ kind: "review" })}>
              Back
            </button>
          </div>
        </>
      )}
    </div>
  );
}
