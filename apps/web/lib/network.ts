// Which Solana network the app is on: Devnet (test SOL, nothing real) or Mainnet (real funds).
// Pure helpers here; the browser's saved choice is in lib/network-store.ts.

export type Cluster = "devnet" | "mainnet";
export const CLUSTERS: Cluster[] = ["devnet", "mainnet"];

export const CLUSTER_LABEL: Record<Cluster, string> = { devnet: "Devnet", mainnet: "Mainnet" };

export const parseCluster = (v: unknown): Cluster => (v === "mainnet" ? "mainnet" : "devnet");

/** Circle's test USDC on Devnet, counted at $1 so a test portfolio reads like a real one. */
export const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** The public RPC for a network, used when no RPC address is set. */
export const PUBLIC_RPC: Record<Cluster, string> = {
  devnet: "https://api.devnet.solana.com",
  mainnet: "https://api.mainnet-beta.solana.com",
};

/** A transaction on Solana's explorer, on the right network. */
export function explorerTx(signature: string, cluster: Cluster): string {
  return `https://explorer.solana.com/tx/${signature}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
}

/** Live trading goes through Jupiter, which runs on Mainnet only: on Devnet every order is paper. */
export const tradesArePaper = (step: number, cluster: Cluster) => step === 0 || cluster === "devnet";

/** The memo text a Devnet trial writes on chain: what the paper trade was, short. */
export function trialMemo(t: { side: "buy" | "sell"; inAmount: number; inSymbol: string; outAmount: number; outSymbol: string }): string {
  const n = (x: number) => (x >= 1000 ? x.toFixed(0) : x >= 1 ? x.toFixed(2) : x.toPrecision(3));
  return `Valine devnet trial: ${t.side} ${n(t.inAmount)} ${t.inSymbol} -> ${n(t.outAmount)} ${t.outSymbol}`.slice(0, 180);
}
