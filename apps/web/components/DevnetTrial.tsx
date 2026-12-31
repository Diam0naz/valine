"use client";

import { useState } from "react";
import { PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { explorerTx, trialMemo } from "@/lib/network";
import { useNetwork } from "@/lib/network-store";
import type { JournalEntry } from "@/lib/order-types";
import { useTrading } from "./trading";

const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

/**
 * After a paper fill on Devnet: sign the trade on Devnet as a free trial of the wallet step. The
 * wallet signs a memo that records the trade, so approving, sending and confirming all run for real,
 * on test SOL. No tokens move; the fill stays a paper fill.
 */
export function DevnetTrial({ entry }: { entry: JournalEntry }) {
  const cluster = useNetwork((s) => s.cluster);
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const { updateEntry } = useTrading();
  const [state, setState] = useState<{ kind: "idle" | "working" | "error"; text?: string }>({ kind: "idle" });
  if (cluster !== "devnet" || entry.mode !== "paper" || !publicKey) return null;
  if (entry.trialSig) {
    return (
      <p className="order-trial muted">
        Signed on Devnet ·{" "}
        <a href={explorerTx(entry.trialSig, "devnet")} target="_blank" rel="noreferrer">
          see it on Solana Explorer
        </a>
      </p>
    );
  }
  const sign = async () => {
    setState({ kind: "working", text: "Approve it in your wallet…" });
    try {
      const memo = trialMemo({ side: entry.side, inAmount: entry.inAmount, inSymbol: entry.input.symbol, outAmount: entry.outAmount, outSymbol: entry.output.symbol });
      const ix = new TransactionInstruction({
        keys: [{ pubkey: publicKey, isSigner: true, isWritable: false }],
        programId: MEMO_PROGRAM,
        data: new TextEncoder().encode(memo) as unknown as Buffer,
      });
      const latest = await connection.getLatestBlockhash();
      const tx = new VersionedTransaction(new TransactionMessage({ payerKey: publicKey, recentBlockhash: latest.blockhash, instructions: [ix] }).compileToV0Message());
      const sig = await sendTransaction(tx, connection);
      setState({ kind: "working", text: "Waiting for Devnet to confirm…" });
      await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
      updateEntry(entry.id, { trialSig: sig });
      setState({ kind: "idle" });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setState({
        kind: "error",
        text: /reject|denied|cancel/i.test(msg)
          ? "You cancelled it in your wallet. Nothing was sent."
          : /insufficient|0x1|no record|debit/i.test(msg)
            ? "This wallet has no test SOL for the fee. Get some in the Portfolio tab, then try again."
            : "Devnet didn't take it just now. Try again in a moment.",
      });
    }
  };
  return (
    <p className="order-trial">
      <button type="button" className="tool-button" disabled={state.kind === "working"} onClick={() => void sign()}>
        Sign it on Devnet
      </button>{" "}
      <span className={state.kind === "error" ? "down" : "muted"}>
        {state.text ?? "A free trial of the wallet step: your wallet signs a note of this trade on Devnet. No tokens move."}
      </span>
    </p>
  );
}
