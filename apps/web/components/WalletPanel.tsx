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
        <p className="muted">
          {address.slice(0, 4)}…{address.slice(-4)}
          {/* Mainnet value (SOL + tokens Jupiter can price), used for the wallet-share warning. */}
          {walletUsd !== null && <> · ${walletUsd.toFixed(2)} on mainnet</>}
        </p>
      )}
    </div>
  );
}
