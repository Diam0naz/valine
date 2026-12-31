"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { PUBLIC_RPC, type Cluster } from "./network";

interface NetworkState {
  /** Devnet until the user switches: testing comes before real funds. */
  cluster: Cluster;
  setCluster: (c: Cluster) => void;
}

export const useNetwork = create<NetworkState>()(
  persist((set) => ({ cluster: "devnet", setCluster: (cluster) => set({ cluster }) }), { name: "valine.network", version: 1 }),
);

/** The RPC the wallet connects through on this network. */
export function rpcUrl(cluster: Cluster): string {
  // NEXT_PUBLIC_SOLANA_RPC_URL is the older single setting; it counts for Devnet when it points there.
  const legacy = process.env.NEXT_PUBLIC_SOLANA_RPC_URL;
  const set =
    cluster === "devnet"
      ? (process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL ?? (legacy && /devnet/i.test(legacy) ? legacy : undefined))
      : process.env.NEXT_PUBLIC_SOLANA_MAINNET_RPC_URL;
  return set && /^https:\/\//.test(set) ? set : PUBLIC_RPC[cluster];
}
