import { SOL_MINT, USDC_MINT, getPrices, searchTokens } from "@/lib/jupiter";
import { DEVNET_USDC, PUBLIC_RPC, parseCluster, type Cluster } from "@/lib/network";

export const dynamic = "force-dynamic";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RPC: Record<Cluster, string> = {
  mainnet: process.env.SOLANA_MAINNET_RPC_URL || PUBLIC_RPC.mainnet,
  devnet: process.env.SOLANA_DEVNET_RPC_URL || PUBLIC_RPC.devnet,
};
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

async function rpc<T>(cluster: Cluster, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC[cluster], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (!res.ok || body.error || body.result === undefined) {
    throw new Error(`RPC ${method} failed: ${body.error?.message ?? `HTTP ${res.status}`}`);
  }
  return body.result;
}

type TokenAccounts = {
  value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number; uiAmount: number | null } } } } } }[];
};

/**
 * A wallet's holdings and USD value. Mainnet: real funds, priced by Jupiter (the wallet-share warning
 * uses this). Devnet: test tokens with no market, so SOL is counted at Mainnet's SOL price and test
 * USDC at $1 to make practice read like the real thing; other test tokens are listed with no value.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const address = params.get("address") ?? "";
  const cluster = parseCluster(params.get("cluster"));
  if (!ADDRESS_RE.test(address)) return Response.json({ error: "Invalid address" }, { status: 400 });
  try {
    const [lamports, ...accounts] = await Promise.all([
      rpc<{ value: number }>(cluster, "getBalance", [address]),
      ...TOKEN_PROGRAMS.map((programId) =>
        rpc<TokenAccounts>(cluster, "getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }]),
      ),
    ]);
    const holdings = new Map<string, number>([[SOL_MINT, lamports.value / 1e9]]);
    // Exact balances in raw units, for sizing exits: the ui amounts are for display.
    const raw = new Map<string, { raw: bigint; decimals: number }>([[SOL_MINT, { raw: BigInt(lamports.value), decimals: 9 }]]);
    for (const acc of accounts.flatMap((a) => a.value)) {
      const { mint, tokenAmount } = acc.account.data.parsed.info;
      if (tokenAmount.uiAmount) holdings.set(mint, (holdings.get(mint) ?? 0) + tokenAmount.uiAmount);
      if (/^\d+$/.test(tokenAmount.amount) && tokenAmount.amount !== "0") {
        const r = raw.get(mint);
        raw.set(mint, { raw: (r?.raw ?? 0n) + BigInt(tokenAmount.amount), decimals: tokenAmount.decimals });
      }
    }
    const mints = [...holdings.keys()];
    const prices: Record<string, number> = {};
    if (cluster === "devnet") {
      Object.assign(prices, await getPrices([SOL_MINT]).catch(() => ({})));
      if (holdings.has(DEVNET_USDC)) prices[DEVNET_USDC] = 1;
    } else {
      for (let i = 0; i < mints.length; i += 50) Object.assign(prices, await getPrices(mints.slice(i, i + 50)));
    }
    let usd = 0;
    for (const [mint, amount] of holdings) usd += amount * (prices[mint] ?? 0);
    const priced = [...holdings]
      // Devnet lists every test token, priced or not; Mainnet only what has a price.
      .filter(([mint, amount]) => prices[mint] || (cluster === "devnet" && amount > 0))
      .map(([mint, amount]) => ({
        mint,
        amount,
        usd: amount * (prices[mint] ?? 0),
        ...(raw.get(mint) && { raw: raw.get(mint)!.raw.toString(), decimals: raw.get(mint)!.decimals }),
      }))
      .sort((a, b) => b.usd - a.usd)
      .slice(0, 100);
    // Symbols for the biggest holdings in one search call; the rest show a shortened mint.
    const symbols: Record<string, string> = { [SOL_MINT]: "SOL", [USDC_MINT]: "USDC", [DEVNET_USDC]: "USDC" };
    if (cluster === "mainnet") try {
      const top = priced.slice(0, 50).map((h) => h.mint).filter((m) => !symbols[m]);
      if (top.length) for (const t of await searchTokens(top.join(","))) symbols[t.mint] = t.symbol;
    } catch {
      /* symbols are cosmetic */
    }
    const named = priced.map((h) => ({ ...h, symbol: symbols[h.mint] ?? `${h.mint.slice(0, 4)}…` }));
    return Response.json({ cluster, usd, sol: holdings.get(SOL_MINT), unpriced: mints.filter((m) => !prices[m]).length, holdings: named });
  } catch (err) {
    console.error("[wallet]", err);
    return Response.json({ error: `Couldn't read this wallet on ${cluster === "devnet" ? "Devnet" : "Mainnet"} just now.` }, { status: 502 });
  }
}
