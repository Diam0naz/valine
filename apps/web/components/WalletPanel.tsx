"use client";

import dynamic from "next/dynamic";
import { useWallet } from "@solana/wallet-adapter-react";
import { useTrading } from "./trading";

// The button reads window/wallet state, so render it on the client only.
const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false },
);

export function WalletPanel() {
  const { publicKey } = useWallet();
  const { walletUsd } = useTrading();
  const address = publicKey?.toBase58();

  return (
    <div className="wallet">
      <WalletMultiButton />
      {address && (
        // Mainnet value (SOL + tokens Jupiter can price), used for the wallet-share warning.
        <span className="wallet-value num" title={`${address} · value on mainnet`}>
          {walletUsd !== null ? `$${walletUsd.toFixed(2)}` : "…"}
        </span>
      )}
    </div>
  );
}
