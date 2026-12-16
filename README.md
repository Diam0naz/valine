# Valine

Solana app: an Anchor program plus a Next.js web app in one pnpm monorepo.

## Phase 0

- [x] Monorepo: Anchor program + pnpm workspace (`apps/*`, `packages/*`)
- [x] Wallet connect (Solana wallet adapter; Phantom, Solflare, Backpack via Wallet Standard)
- [x] Chat that quotes a live SOL price (Claude + a `get_sol_price` tool)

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
cp .env.example apps/web/.env.local   # then set ANTHROPIC_API_KEY
```

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Run the web app on http://localhost:3000 |
| `pnpm check` | Typecheck, test and build every JS package |
| `pnpm build:program` | `anchor build` |
| `pnpm test:program` | Build the program and run its LiteSVM tests |

## How the chat gets the price

`/api/chat` sends the conversation to Claude (`claude-opus-5-5`) with one tool,
`get_sol_price`. When Claude calls it, the server runs `getSolPrice()` from
`@valine/price` and hands the result back, so every quoted price is live, with
its source and timestamp. The API key stays on the server.
