"use client";

import dynamic from "next/dynamic";
import { useWallet } from "@solana/wallet-adapter-react";
import { useTrading } from "./trading";

// The button reads window/wallet state, so render it on the client only.
const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false },
);

/** Tokkenly's site, set by the team. No link is shown until it's configured: a wrong ramp URL is worse than none. */
const TOKKENLY_URL = /^https:\/\//.test(process.env.NEXT_PUBLIC_TOKKENLY_URL ?? "") ? process.env.NEXT_PUBLIC_TOKKENLY_URL : null;

export function WalletPanel() {
  const { publicKey } = useWallet();
  const { walletUsd, cluster } = useTrading();
  const address = publicKey?.toBase58();

  return (
    <div className="wallet">
      {TOKKENLY_URL && (
        // Ramps are Tokkenly's: Valine only links out (docs/context.md). Naira in, crypto out.
        <a className="tool-button ramp" href={TOKKENLY_URL} target="_blank" rel="noopener noreferrer" title="Buy or sell crypto for naira on Tokkenly (opens their site)">
          Add funds ↗
        </a>
      )}
      <WalletMultiButton />
      {address && (
        // Value on the chosen network: real funds on Mainnet (the wallet-share warning uses it), practice on Devnet.
        <span className={`wallet-value num ${cluster}`} title={`${address} · ${cluster === "devnet" ? "test funds on Devnet, valued at Mainnet prices" : "value on Mainnet"}`}>
          {walletUsd !== null ? `$${walletUsd.toFixed(2)}` : "…"}
        </span>
      )}
    </div>
  );
}
