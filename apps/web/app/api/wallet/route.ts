import { SOL_MINT, USDC_MINT, getPrices, searchTokens } from "@/lib/jupiter";

export const dynamic = "force-dynamic";

const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RPC = process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, {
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

/** Mainnet USD value of a wallet (SOL + SPL tokens Jupiter can price), for the wallet-share warning. */
export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get("address") ?? "";
  if (!ADDRESS_RE.test(address)) return Response.json({ error: "Invalid address" }, { status: 400 });
  try {
    const [lamports, ...accounts] = await Promise.all([
      rpc<{ value: number }>("getBalance", [address]),
      ...TOKEN_PROGRAMS.map((programId) =>
        rpc<TokenAccounts>("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }]),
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
    for (let i = 0; i < mints.length; i += 50) Object.assign(prices, await getPrices(mints.slice(i, i + 50)));
    let usd = 0;
    for (const [mint, amount] of holdings) usd += amount * (prices[mint] ?? 0);
    const priced = [...holdings]
      .filter(([mint]) => prices[mint])
      .map(([mint, amount]) => ({
        mint,
        amount,
        usd: amount * prices[mint]!,
        ...(raw.get(mint) && { raw: raw.get(mint)!.raw.toString(), decimals: raw.get(mint)!.decimals }),
      }))
      .sort((a, b) => b.usd - a.usd)
      .slice(0, 100);
    // Symbols for the biggest holdings in one search call; the rest show a shortened mint.
    const symbols: Record<string, string> = { [SOL_MINT]: "SOL", [USDC_MINT]: "USDC" };
    try {
      const top = priced.slice(0, 50).map((h) => h.mint).filter((m) => !symbols[m]);
      if (top.length) for (const t of await searchTokens(top.join(","))) symbols[t.mint] = t.symbol;
    } catch {
      /* symbols are cosmetic */
    }
    const named = priced.map((h) => ({ ...h, symbol: symbols[h.mint] ?? `${h.mint.slice(0, 4)}…` }));
    return Response.json({ usd, sol: holdings.get(SOL_MINT), unpriced: mints.filter((m) => !prices[m]).length, holdings: named });
  } catch (err) {
    console.error("[wallet]", err);
    return Response.json({ error: err instanceof Error ? err.message : "Wallet lookup failed" }, { status: 502 });
  }
}
