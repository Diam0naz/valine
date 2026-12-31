"use client";

import { useState } from "react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LADDER } from "@valine/risk";
import { CLUSTER_LABEL, type Cluster } from "@/lib/network";
import { useNetwork } from "@/lib/network-store";
import { paperCash, viewFor, type PortfolioView } from "@/lib/portfolio/model";
import { usePortfolio } from "@/lib/portfolio/store";
import { useCoach } from "@/lib/coach/store";
import { useTerminal } from "@/lib/terminal/store";
import { useTrading } from "../trading";

const usd = (x: number) => `${x < 0 ? "-" : ""}$${Math.abs(x).toLocaleString("en-US", { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 })}`;
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/**
 * Devnet or Mainnet. Devnet is the default: test SOL, nothing real, every order paper. Moving to
 * Mainnet asks first and says what it means at the user's go-live step.
 */
export function NetworkSwitch({ compact = false }: { compact?: boolean }) {
  const cluster = useNetwork((s) => s.cluster);
  const setCluster = useNetwork((s) => s.setCluster);
  const { settings } = useTrading();
  const pick = (c: Cluster) => {
    if (c === cluster) return;
    if (c === "mainnet") {
      const live = settings.step > 0;
      const ok = window.confirm(
        `Switch to Mainnet?\n\nYour wallet balance will be your real funds.` +
          (live
            ? ` Your go-live step is "${LADDER[settings.step].name}", so confirmed orders will ask your wallet to sign real swaps with real money.`
            : " Orders stay paper until you step up the go-live ladder in Settings."),
      );
      if (!ok) return;
    }
    setCluster(c);
  };
  return (
    <div className={`segmented net-switch ${cluster}${compact ? " compact" : ""}`} role="group" aria-label="Solana network">
      {(["devnet", "mainnet"] as Cluster[]).map((c) => (
        <button
          key={c}
          type="button"
          className={c === cluster ? "on" : ""}
          onClick={() => pick(c)}
          title={c === "devnet" ? "Devnet: test SOL and tokens, nothing real. Every order is paper." : "Mainnet: your real wallet and real funds."}
        >
          {CLUSTER_LABEL[c]}
        </button>
      ))}
    </div>
  );
}

/** The top of the Portfolio: which network, which mode, and the two accounts side by side. */
export function AccountBar() {
  const cluster = useNetwork((s) => s.cluster);
  const { publicKey } = useWallet();
  const { settings, walletUsd, journal } = useTrading();
  const view = usePortfolio((s) => s.view);
  const setView = usePortfolio((s) => s.setView);
  const paperPositions = usePortfolio((s) => s.paperPositions);
  const snap = usePortfolio((s) => s.snapshot);
  const start = useCoach((s) => s.paperAccountUsd);
  const address = publicKey?.toBase58() ?? null;
  const shown: PortfolioView = viewFor(view, cluster, !!address);
  const paper = paperCash(journal, start);
  const equity = paper.cash + (paperPositions ?? 0);
  const pnl = equity - paper.start;
  const sol = snap?.source === "wallet" ? snap.holdings.find((h) => h.symbol === "SOL")?.amount : undefined;
  const openSettings = () => {
    const t = useTerminal.getState();
    t.setActivityTab("coach");
    t.setOpen("activity", true);
  };

  return (
    <section className={`pf-account ${cluster}`}>
      <div className="pf-account-row">
        <NetworkSwitch />
        <span className={`pf-mode ${settings.paper ? "paper" : "live"}`} title={cluster === "devnet" ? "On Devnet every order is paper." : LADDER[settings.step].note}>
          {settings.paper ? "Paper trading" : settings.step === 1 ? "Live · small" : "Live"}
          {cluster === "devnet" && settings.step > 0 && <span className="muted"> · live needs Mainnet</span>}
        </span>
        <span className="pf-addr muted num" title={address ?? undefined}>
          {address ? short(address) : "No wallet connected"}
        </span>
      </div>
      <p className="pf-net-note">
        {cluster === "devnet"
          ? "Devnet: test SOL and test tokens, nothing real. Every order is a paper trade, and you can sign it on Devnet to practise the wallet step for free."
          : settings.paper
            ? "Mainnet: your real wallet. Orders are still paper until you step up the go-live ladder."
            : "Mainnet with live trading: confirmed orders swap real funds after your wallet signs."}
      </p>
      <div className="pf-cards">
        <button type="button" className={`pf-card${shown === "wallet" ? " on" : ""}`} disabled={!address} onClick={() => setView("wallet")}>
          <span className="label">Wallet on {CLUSTER_LABEL[cluster]}</span>
          <span className="pf-card-value num">{address ? (walletUsd !== null ? usd(walletUsd) : "…") : "—"}</span>
          <span className="muted pf-card-sub">
            {!address
              ? "Connect a wallet to see it"
              : cluster === "devnet"
                ? `${sol !== undefined ? `${sol.toFixed(3)} test SOL · ` : ""}valued at Mainnet prices, for practice`
                : "Real funds"}
          </span>
        </button>
        <button type="button" className={`pf-card${shown === "paper" ? " on" : ""}`} onClick={() => setView("paper")}>
          <span className="label">Paper account</span>
          <span className="pf-card-value num">{usd(equity)}</span>
          <span className="muted pf-card-sub">
            <span className={pnl >= 0 ? "up" : "down"}>
              {pnl >= 0 ? "+" : ""}
              {usd(pnl)} ({paper.start > 0 ? ((pnl / paper.start) * 100).toFixed(1) : "0"}%)
            </span>{" "}
            · {usd(paper.cash)} cash · {paper.trades} trades
          </span>
        </button>
      </div>
      <div className="pf-account-row small">
        {cluster === "devnet" && address && <TestSol />}
        <span className="muted">
          Paper account started at {usd(paper.start)}.{" "}
          <button type="button" className="link" onClick={openSettings}>
            Change in Coach
          </button>
          {view !== "auto" && (
            <>
              {" · "}
              <button type="button" className="link" onClick={() => setView("auto")} title="Paper on Devnet, the wallet on Mainnet">
                Show by network
              </button>
            </>
          )}
        </span>
        {paper.cash < 0 && <span className="down">The paper account has spent more than it started with.</span>}
      </div>
    </section>
  );
}

/** Asks Devnet's faucet for 1 test SOL, to pay the tiny fees of Devnet trials. */
function TestSol() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const { refreshWallet } = useTrading();
  const [state, setState] = useState<{ kind: "idle" | "working" | "done" | "error"; text?: string }>({ kind: "idle" });
  const get = async () => {
    if (!publicKey) return;
    setState({ kind: "working" });
    try {
      const sig = await connection.requestAirdrop(publicKey, LAMPORTS_PER_SOL);
      const latest = await connection.getLatestBlockhash();
      await connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
      setState({ kind: "done", text: "1 test SOL arrived." });
      refreshWallet();
    } catch {
      setState({
        kind: "error",
        text: "Devnet's faucet is busy or has hit its limit for now. Try again later, or use Solana's web faucet at faucet.solana.com.",
      });
    }
  };
  return (
    <span className="pf-testsol">
      <button type="button" className="tool-button" disabled={state.kind === "working"} onClick={() => void get()}>
        {state.kind === "working" ? "Asking the faucet…" : "Get 1 test SOL"}
      </button>
      {state.text && <span className={state.kind === "error" ? "down" : "up"}>{state.text}</span>}
    </span>
  );
}
