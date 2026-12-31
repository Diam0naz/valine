"use client";

import { LevelInputs } from "./chart/LevelInputs";
import { useLevels } from "@/lib/chart/levels";
import { offlineMessage } from "@/lib/offline/status";
import { useEffect, useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { checkTrade, formatUsd, maxLossAt, priceOf, usdToMicros } from "@valine/risk";
import { fillUsd } from "@/lib/journal";
import type { JournalEntry, OrderDraft, OrderPreview } from "@/lib/order-types";
import { auditFill } from "@/lib/pulse/mev";
import { usePulse } from "@/lib/pulse/store";
import { isExit } from "@/lib/portfolio/model";
import { useTrading } from "./trading";
import { DevnetTrial } from "./DevnetTrial";
import { CoachCalls, type CoachResult } from "./coach/CoachCalls";
import { useCoach } from "@/lib/coach/store";
import { moodMismatch, moodText } from "@valine/mood";
import { moodToken, useDailyMood } from "@/lib/mood";
import { LADDER } from "@valine/risk";

/** Stop and show the new numbers if the fresh quote at Confirm is this much worse than the preview. */
const MAX_DRIFT = 0.02;

type State =
  | { kind: "idle" }
  | { kind: "working"; step: string }
  | { kind: "moved"; fresh: OrderPreview }
  | { kind: "done"; entry: JournalEntry }
  | { kind: "error"; message: string; violations?: string[] }
  | { kind: "dismissed" };

const fmt = (n: number, max = 6) => n.toLocaleString(undefined, { maximumFractionDigits: n >= 1 ? Math.min(max, 4) : max });
const usd = (n: number) => `$${n.toFixed(2)}`;

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function fromBase64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function OrderCard({ draft }: { draft: OrderDraft }) {
  const trading = useTrading();
  const { publicKey, signTransaction } = useWallet();
  const [why, setWhy] = useState(`${draft.thesis}\nWrong if: ${draft.invalidation}`);
  const [state, setState] = useState<State>({ kind: "idle" });
  const paper = trading.settings.paper;
  // Coach mode: your calls before Confirm. Exits to stables skip it: getting out must stay fast.
  const coachOn = useCoach((s) => s.enabled) && !isExit(draft.input.mint, draft.output.mint);
  const [calls, setCalls] = useState<CoachResult | null>(null);

  const exit = isExit(draft.input.mint, draft.output.mint);
  const tradedMint = draft.side === "buy" ? draft.output.mint : draft.input.mint;
  // The market's daily mood for this token, and a note when the trade doesn't suit it.
  const mood = useDailyMood(exit ? null : moodToken(draft.symbol, tradedMint));
  const moodNote = mood ? moodMismatch(mood, { side: draft.side, exit }) : null;
  const tokenPrice = draft.side === "buy" ? draft.usd / draft.outAmount : draft.usd / draft.inAmount;
  // Max loss under the user's limits: at their wrong-if (coach call, else the agent's), or the whole trade.
  const usdMicros = draft.usdMicros ? BigInt(draft.usdMicros) : usdToMicros(draft.usd);
  // Wrong-if and target live in the shared levels store, so the chart's lines and this card move
  // together. In coach mode the wrong-if starts empty (it's the trader's call); otherwise it starts
  // at the agent's suggestion.
  const level = useLevels((s) => s.cards[draft.id]);
  const closed = state.kind === "done" || state.kind === "dismissed";
  useEffect(() => {
    const levels = useLevels.getState();
    if (exit || closed) return levels.close(draft.id);
    levels.open({
      id: draft.id,
      symbol: draft.symbol,
      mint: draft.side === "buy" ? draft.output.mint : draft.input.mint,
      side: draft.side,
      entry: tokenPrice,
      wrongIf: coachOn ? null : (draft.invalidationPrice ?? null),
      target: null,
      suggestedWrongIf: draft.invalidationPrice ?? null,
    });
    return () => useLevels.getState().close(draft.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.id, exit, closed]);
  const wrongIf = level ? level.wrongIf : (draft.invalidationPrice ?? null);
  const target = level?.target ?? null;
  const entryE12 = draft.priceE12 ? BigInt(draft.priceE12) : null;
  const maxLoss = exit ? 0n : entryE12 && wrongIf ? maxLossAt(usdMicros, entryE12, priceOf(wrongIf)) : usdMicros;
  // Re-check the rails in the browser too: today's loss may have changed since the preview.
  const local = checkTrade(
    {
      trade: usdMicros,
      lossToday: trading.today.loss,
      maxLoss,
      wallet: trading.walletUsd === null ? null : usdToMicros(trading.walletUsd),
      exit,
      killSwitch: trading.settings.killSwitch,
      drawdown: trading.drawdown.drawdown,
    },
    // the limits of the user's go-live step
    trading.limits,
  );

  async function confirm(acceptMoved?: OrderPreview) {
    if (!paper && (!publicKey || !signTransaction)) {
      setState({ kind: "error", message: "Connect a wallet that can sign, or turn paper mode back on." });
      return;
    }
    setState({ kind: "working", step: "Getting a fresh quote…" });
    try {
      const res = await fetch("/api/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inputMint: draft.input.mint,
          outputMint: draft.output.mint,
          amountRaw: draft.amountRaw,
          trade: trading.tradeContext(),
          wrongIf,
        }),
      });
      const data = (await res.json()) as {
        preview?: OrderPreview;
        transaction?: string;
        requestId?: string;
        refused?: boolean;
        violations?: string[];
        error?: string;
      };
      if (data.refused) {
        setState({ kind: "error", message: "Refused by your risk limits.", violations: data.violations });
        return;
      }
      if (!res.ok || !data.preview) throw new Error(data.error ?? `HTTP ${res.status}`);
      const fresh = data.preview;

      const reference = acceptMoved ?? draft;
      if (fresh.outAmount < reference.outAmount * (1 - MAX_DRIFT)) {
        setState({ kind: "moved", fresh });
        return;
      }

      const base = {
        id: draft.id,
        at: Date.now(),
        side: draft.side,
        symbol: draft.symbol,
        input: fresh.input,
        output: fresh.output,
        why: coachOn && calls ? `${calls.thesis}\nWrong if: ${calls.wrongIf}` : why.trim(),
        // For the journal review: what was traded, at what USD price, and when the idea is wrong.
        mint: draft.side === "buy" ? fresh.output.mint : fresh.input.mint,
        thesis: coachOn && calls?.thesis ? calls.thesis : draft.thesis,
        invalidation: wrongIf ? `price reaches ${wrongIf}` : draft.invalidation,
        invalidationPrice: wrongIf,
        targetPrice: target,
        ...(coachOn && calls?.record && { coach: calls.record }),
      };
      /** USD per token of the traded token, from the amounts that actually filled. */
      const entryPrice = (inAmount: number, outAmount: number) => {
        const qty = draft.side === "buy" ? outAmount : inAmount;
        return qty > 0 ? fresh.usd / qty : undefined;
      };

      if (paper) {
        // Simulated fill at the fresh quote. Nothing is signed or sent.
        const entry: JournalEntry = {
          ...base,
          mode: "paper",
          inAmount: fresh.inAmount,
          outAmount: fresh.outAmount,
          usd: fresh.usd,
          inRaw: fresh.amountRaw,
          outRaw: fresh.outRaw,
          usdMicros: fillUsd(fresh, fresh.amountRaw, fresh.outRaw, fresh.usdMicros),
          entryPrice: entryPrice(fresh.inAmount, fresh.outAmount),
          status: "filled",
        };
        trading.addEntry(entry);
        setState({ kind: "done", entry });
        return;
      }

      // Live: the user's wallet signs; the server only forwards the signed bytes to Jupiter.
      if (!data.transaction || !data.requestId) throw new Error("Jupiter returned no transaction to sign.");
      setState({ kind: "working", step: "Approve the transaction in your wallet…" });
      const tx = VersionedTransaction.deserialize(fromBase64(data.transaction));
      const signed = await signTransaction!(tx);
      setState({ kind: "working", step: "Sending…" });
      const exec = await fetch("/api/execute", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ signedTransaction: toBase64(signed.serialize()), requestId: data.requestId, quotedAt: fresh.quotedAt }),
      });
      const result = (await exec.json()) as {
        status?: string;
        signature?: string;
        error?: string;
        code?: number;
        totalInputAmount?: string;
        totalOutputAmount?: string;
        outputAmountResult?: string;
      };
      const filled = result.status === "Success";
      const inAmount = result.totalInputAmount ? Number(result.totalInputAmount) / 10 ** fresh.input.decimals : fresh.inAmount;
      const outAmount = result.totalOutputAmount ? Number(result.totalOutputAmount) / 10 ** fresh.output.decimals : fresh.outAmount;
      // Pulse's MEV audit: what the route produced vs what was quoted.
      const routeOut = result.outputAmountResult ? Number(result.outputAmountResult) / 10 ** fresh.output.decimals : null;
      const audit = filled && routeOut !== null ? auditFill(fresh.outAmount, routeOut, fresh.slippageBps ?? null) : null;
      if (audit) {
        usePulse.getState().pushEvents([
          {
            id: `mev:${draft.id}`,
            key: `mev:${draft.id}`,
            at: Date.now(),
            kind: "mev",
            severity: audit.suspicious ? "alert" : "info",
            symbol: draft.symbol.toUpperCase(),
            timeframe: "fill",
            bar: Math.floor(Date.now() / 1000),
            price: entryPrice(inAmount, outAmount) ?? 0,
            text: `${draft.side} ${draft.symbol} ${audit.text}`,
          },
        ]);
      }
      const entry: JournalEntry = {
        ...base,
        ...(audit && { fillAudit: audit }),
        mode: "live",
        inAmount,
        outAmount,
        usd: fresh.usd,
        inRaw: result.totalInputAmount ?? fresh.amountRaw,
        outRaw: result.totalOutputAmount ?? fresh.outRaw,
        usdMicros: fillUsd(fresh, result.totalInputAmount ?? fresh.amountRaw, result.totalOutputAmount ?? fresh.outRaw, fresh.usdMicros),
        entryPrice: entryPrice(inAmount, outAmount),
        status: filled ? "filled" : "failed",
        signature: result.signature,
        error: filled ? undefined : (result.error ?? `Jupiter code ${result.code ?? "unknown"}`),
      };
      trading.addEntry(entry);
      trading.refreshWallet();
      setState(filled ? { kind: "done", entry } : { kind: "error", message: entry.error! });
    } catch (err) {
      const msg = offlineMessage(err);
      setState({ kind: "error", message: /reject|denied|cancel/i.test(msg) ? "You cancelled the signature. Nothing was sent." : msg });
    }
  }

  if (state.kind === "dismissed") return <p className="order-card dismissed muted">Order dismissed.</p>;

  const busy = state.kind === "working";
  const done = state.kind === "done";

  return (
    <div className={`order-card ${draft.side}`}>
      <div className="order-head">
        <strong>
          {draft.side === "buy" ? "Buy" : "Sell"} {draft.symbol}
        </strong>
        <span className={`mode ${paper ? "paper" : "live"}`} title={LADDER[trading.settings.step].note}>
          {paper ? "PAPER" : trading.settings.step === 1 ? "LIVE · SMALL" : "LIVE"}
        </span>
      </div>
      <dl>
        {mood && (
          <>
            <dt>Market mood</dt>
            <dd className={moodNote ? "warn" : ""}>
              {moodText(mood)} <span className="muted">· daily</span>
            </dd>
          </>
        )}
        <dt>You pay</dt>
        <dd>
          {fmt(draft.inAmount)} {draft.input.symbol} <span className="muted">≈ {usd(draft.usd)}</span>
        </dd>
        <dt>You get (quote)</dt>
        <dd>
          {fmt(draft.outAmount)} {draft.output.symbol}
        </dd>
        <dt>Price</dt>
        <dd>
          {draft.symbol} ≈ ${fmt(tokenPrice, 8)}
        </dd>
        <dt>Price impact</dt>
        <dd className={draft.priceImpactPct !== null && Math.abs(draft.priceImpactPct) > 1 ? "warn" : ""}>
          {draft.priceImpactPct === null ? "—" : `${draft.priceImpactPct.toFixed(3)}%`}
        </dd>
        <dt>Fee</dt>
        <dd>
          {draft.feeBps === null ? "—" : `${(draft.feeBps / 100).toFixed(2)}%`}
          {draft.feeSymbol && draft.feeBps !== null && <span className="muted"> in {draft.feeSymbol}</span>}
          {draft.referralFeeBps !== null && (
            <span className="muted"> · includes Valine fee {(draft.referralFeeBps / 100).toFixed(2)}%</span>
          )}
        </dd>
        <dt>Route</dt>
        <dd>
          {draft.route.join(" → ") || "—"}
          {draft.router && <span className="muted"> ({draft.router})</span>}
        </dd>
        {draft.mev && (
          <>
            <dt>MEV (Pulse)</dt>
            <dd className={draft.mev.risk === "high" ? "warn" : ""}>
              <span className={`mev-risk ${draft.mev.risk}`}>{draft.mev.risk}</span>{" "}
              {draft.slippageBps !== null && draft.slippageBps !== undefined && <>slippage {draft.slippageBps} bps</>}
              {draft.mev.capped && <span className="muted"> · capped by Pulse</span>}
              <span className="muted"> · up to {usd(draft.mev.exposureUsd)} exposed</span>
              {draft.mev.split > 1 && <span className="muted"> · consider {draft.mev.split} smaller orders</span>}
            </dd>
          </>
        )}
        {!coachOn && !exit && (
          <>
            <dt>Wrong if / target</dt>
            <dd>
              <LevelInputs id={draft.id} side={draft.side} entry={tokenPrice} disabled={busy || done} />
            </dd>
          </>
        )}
        <dt>Max loss</dt>
        <dd className={exit ? "muted" : ""}>
          {exit ? (
            "exit: takes risk off"
          ) : (
            <>
              {formatUsd(maxLoss)}{" "}
              <span className="muted">
                {wrongIf ? `if price reaches ${wrongIf}` : "no wrong-if set: the whole trade"} · {formatUsd(trading.today.loss)} lost today of $
                {trading.settings.risk.dailyLossCapUsd}
              </span>
            </>
          )}
        </dd>
        {draft.minOutAmount ? (
          <>
            <dt>Worst case</dt>
            <dd>
              {fmt(draft.minOutAmount)} {draft.output.symbol} <span className="muted">(minimum the order accepts)</span>
            </dd>
          </>
        ) : null}
      </dl>
      {[...draft.warnings, ...local.warnings.filter((w) => w.code === "wallet_share").map((w) => w.message), ...(moodNote ? [`Market mood: ${moodNote}`] : [])]
        .filter((w, i, all) => all.indexOf(w) === i)
        .map((w) => (
          <p key={w} className="order-warning">
            ⚠ {w}
          </p>
        ))}
      {!local.ok &&
        local.violations.map((v) => (
          <p key={v.code} className="order-violation">
            ✕ {v.message}
          </p>
        ))}
      {coachOn ? (
        <CoachCalls draft={draft} price={tokenPrice} onChange={setCalls} disabled={busy || done} />
      ) : (
        <label className="why">
          Why (saved in your journal)
          <textarea value={why} onChange={(e) => setWhy(e.target.value)} rows={3} maxLength={1000} disabled={busy || done} />
        </label>
      )}

      {state.kind === "moved" && (
        <div className="order-moved">
          <p>
            The price moved since the preview: you would now get {fmt(state.fresh.outAmount)} {state.fresh.output.symbol} (was{" "}
            {fmt(draft.outAmount)}).
          </p>
          <button className="confirm" onClick={() => void confirm(state.fresh)}>
            Confirm at the new price
          </button>
        </div>
      )}
      {state.kind === "working" && <p className="muted">{state.step}</p>}
      {state.kind === "error" && (
        <div className="order-error">
          <p>{state.message}</p>
          {state.violations?.map((v) => <p key={v}>✕ {v}</p>)}
        </div>
      )}
      {done && (
        <p className="order-done">
          {state.entry.mode === "paper" ? "Paper fill" : "Filled"}: {fmt(state.entry.inAmount)} {state.entry.input.symbol} →{" "}
          {fmt(state.entry.outAmount)} {state.entry.output.symbol}
          {state.entry.fillAudit && (
            <span className={state.entry.fillAudit.suspicious ? "warn" : "muted"}> · Pulse: {state.entry.fillAudit.text}</span>
          )}
          {state.entry.signature && (
            <>
              {" · "}
              <a href={`https://solscan.io/tx/${state.entry.signature}`} target="_blank" rel="noreferrer">
                view transaction
              </a>
            </>
          )}
        </p>
      )}
      {done && (
        <DevnetTrial entry={trading.journal.find((e) => e.id === state.entry.id) ?? state.entry} />
      )}

      {!done && state.kind !== "moved" && (
        <div className="order-actions">
          <button className="confirm" disabled={busy || !local.ok || (coachOn && !calls?.ready)} onClick={() => void confirm()}>
            {paper ? "Confirm paper trade" : "Confirm & sign"}
          </button>
          <button className="dismiss" disabled={busy} onClick={() => setState({ kind: "dismissed" })}>
            Dismiss
          </button>
        </div>
      )}
      {!done && (
        <p className="fine muted">
          {paper
            ? "Paper mode: Confirm takes a fresh quote and records a simulated fill. Nothing is signed or sent."
            : "Confirm takes a fresh quote; your wallet then shows the transaction for you to approve or reject."}
        </p>
      )}
    </div>
  );
}
