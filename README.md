# Valine

Solana app: an Anchor program plus a Next.js web app in one pnpm monorepo.

## Phase 0

- [x] Monorepo: Anchor program + pnpm workspace (`apps/*`, `packages/*`)
- [x] Wallet connect (Solana wallet adapter; Phantom, Solflare, Backpack via Wallet Standard)
- [x] Chat that quotes a live SOL price (Gemini, Claude fallback, + a `get_sol_price` tool)

## Layout

```
programs/valine/     Anchor program (Rust, LiteSVM tests)
apps/web/            Next.js app: wallet connect + chat UI, /api/chat, /api/price
packages/price/      @valine/price: live SOL/USD (Jupiter, CoinGecko fallback)
```

## Prerequisites

- Rust 1.89 (pinned by `rust-toolchain.toml`), Solana CLI, Anchor 1.2.2 (`avm use 1.2.2`)
- Node 22+, pnpm 10

## Setup

```bash
pnpm install
cp .env.example apps/web/.env.local   # then set GEMINI_API_KEY and/or ANTHROPIC_API_KEY
```

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Run the web app on http://localhost:3000 |
| `pnpm check` | Typecheck, test and build every JS package |
| `pnpm build:program` | `anchor build` |
| `pnpm test:program` | Build the program and run its LiteSVM tests |

## How the chat gets the price

`/api/chat` tries a free Gemini model first and falls back to Claude
(`claude-opus-5-5`, paid) when Gemini isn't configured or fails:

1. **Gemini**, if `GEMINI_API_KEY` is set. Models are tried in order:
   `gemini-3.8-flash`, `gemini-3.6-flash`, then `gemini-3.5-flash-lite`
   (override with `GEMINI_MODEL` and `GEMINI_FALLBACK_MODELS`). On a
   429/500/503/504 a model is retried twice and then skipped for 60 s.
   A blocked or empty reply counts as a failure.
2. **Claude**, on any Gemini failure, through the SDK's tool runner.

Both providers get the same system prompt and one tool, `get_sol_price`
(`apps/web/lib/tools.ts`). When the model calls it, the server runs
`getSolPrice()` from `@valine/price` and hands back the result, so every quoted
price is live, with its source and timestamp. The response is
`{ reply, provider, model }`, and the chat shows the model name under each
reply. API keys stay on the server.
