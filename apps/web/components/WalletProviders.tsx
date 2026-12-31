"use client";

import { useMemo, type ReactNode } from "react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { rpcUrl, useNetwork } from "@/lib/network-store";

export function WalletProviders({ children }: { children: ReactNode }) {
  // The wallet's connection follows the network switch (Devnet by default).
  const cluster = useNetwork((s) => s.cluster);
  const endpoint = rpcUrl(cluster);
  // Empty list: Phantom, Solflare, Backpack, etc. register themselves through Wallet Standard.
  const wallets = useMemo(() => [], []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
