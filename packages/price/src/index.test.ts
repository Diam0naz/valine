import { test } from "node:test";
import assert from "node:assert/strict";
import { getSolPrice, WSOL_MINT } from "./index.ts";

function fakeFetch(routes: Record<string, unknown | number>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    const value = key === undefined ? 404 : routes[key];
    if (typeof value === "number") return new Response("nope", { status: value });
    return new Response(JSON.stringify(value), { status: 200 });
  }) as typeof fetch;
}

test("uses Jupiter when it answers", async () => {
  const p = await getSolPrice(
    fakeFetch({ "jup.ag": { [WSOL_MINT]: { usdPrice: 123.45, priceChange24h: 1.5 } } }),
  );
  assert.equal(p.source, "jupiter");
  assert.equal(p.usd, 123.45);
  assert.equal(p.change24hPct, 1.5);
});

test("falls back to CoinGecko when Jupiter fails", async () => {
  const p = await getSolPrice(
    fakeFetch({ "jup.ag": 500, coingecko: { solana: { usd: 99.1 } } }),
  );
  assert.equal(p.source, "coingecko");
  assert.equal(p.usd, 99.1);
});

test("rejects garbage prices and reports every failure", async () => {
  await assert.rejects(
    getSolPrice(fakeFetch({ "jup.ag": { [WSOL_MINT]: { usdPrice: 0 } }, coingecko: 429 })),
    /All SOL price sources failed: Jupiter .*; .*HTTP 429/,
  );
});
