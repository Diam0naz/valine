"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";

// The button reads window/wallet state, so render it on the client only.
const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false },
);

export function WalletPanel() {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    if (!publicKey) {
      setBalance(null);
      return;
    }
    let cancelled = false;
    connection
      .getBalance(publicKey)
      .then((lamports) => !cancelled && setBalance(lamports / LAMPORTS_PER_SOL))
      .catch(() => !cancelled && setBalance(null));
    return () => {
      cancelled = true;
    };
  }, [connection, publicKey]);

  return (
    <div className="wallet">
      <WalletMultiButton />
      {publicKey && (
        <p className="muted">
          {publicKey.toBase58().slice(0, 4)}…{publicKey.toBase58().slice(-4)}
          {balance !== null && <> · {balance.toFixed(4)} SOL</>}
        </p>
      )}
    </div>
  );
}
