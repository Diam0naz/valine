# Valine: project context

Handed over from planning chats on 17 Dec 2026. This file holds the decisions and the reasons behind them.
If the code disagrees with this file, point it out and ask. Don't silently pick one.

## What Valine is

A chat-first Solana trading companion for beginners with small capital, starting with young Nigerians.
The user types or drops a chart screenshot. Valine weighs top-trader activity, sentiment and technicals,
explains what is going on in plain words, and builds a trade for the user to sign.

**The core of the product is the insight engine, not the chat window.** An earlier plan lost this and
became "chat on top of Jupiter". Don't let that happen again.

Valine helps people decide. It never promises profit, and it never says AI makes trading less risky.

## Decisions already made

- **v1 wedge:** spot trading by chat. The user signs every trade. Non-custodial.
- **Markets in v1:** major tokens, stablecoins, and the tokenized stocks and gold Jupiter routes.
  *Updated 17 Dec:* plus Solana tokens that pass the curated feed's quality gate (verified or organic,
  $150k+ liquidity, $1M+ market cap). Memecoin sniping and launchpad mechanics stay out of v1.
- **Aggregate, don't rebuild:** Jupiter handles swaps, limit orders, prices and token info.
- **Ramps:** link out to Tokkenly. No ramp code.
- **Charts:** reuse the trading terminal from the attention-fi repo (lightweight-charts + Binance public data).
  Tokens not on Binance need a second source later.
- **Revenue:** a small Jupiter integrator fee on swaps. It needs a referral account that Josh creates from his wallet.
- **Interface:** mobile-first Next.js PWA with Phantom, Solflare and Mobile Wallet Adapter.
  *Updated 17 Dec:* the app is a desktop terminal (chart grid, windows, drawings, chat) with a narrow
  single-column layout. The PWA manifest and Mobile Wallet Adapter are still to do.
- **Insight engine is in v1**, on slower data (refreshed every few minutes). Doubt rules moved into v1 with it.

Added on 17 Dec, after the hand-over (see docs/alignment.md for where the code stands):

- **Teaching, the 80/20 split:** Valine does the 80% (data, analysis, sizing maths, execution, monitoring)
  and teaches the user the 20% that is theirs: five calls on every trade, in order: context, thesis,
  wrong-if, size, review. Coach mode asks for them on each order card; a Coach tab has drills and lessons.
- **Attention feed in v1, as context only:** crypto news, search trends and Fear & Greed grouped into topics
  with an attention graph. It leads to reading a chart, setting an alert or planning a trade with the
  user's own calls. It never proposes an order.
- **Yield layer in v1, paper only:** live rates on tokenized stocks (Kamino xStocks), the overlay ladder,
  and simulated overlays. Nothing is deposited or borrowed on-chain.
- **Portfolio protection and rebalancing:** fast exits to USDC and rebalance plans, as batches the user
  signs. The always-on layer alerts on drawdowns and crashes and prepares the exit; it never sells.

- **Markets page (added 22 Dec, Josh's call):** the home screen lists tokenized stocks against the real
  share price, the idea taken from another builder's markets page and rebuilt in Valine's own design. A gap
  only counts while the US market is open and the pool is deep. Trade fills the chat; the order card, rails
  and signature still apply. Share prices come from Finnhub (free key); a history of each gap is not built yet.

- **Safety and testing upgrades (added 22 Dec, Josh's call):** a kill switch, a 60-second stale-price
  block and a drawdown stop in the risk rails; a go-live ladder (paper, live at a tenth of the limits,
  live at full limits) that unlocks by paper record, needs the user's confirmation to step up and steps
  down by itself when live results drift; a market mood label (trending, sideways, choppy, crash) on
  charts and order cards; and a luck check in the Lab that raises the bar with every variant tried.
  Nothing trades on its own: no 24/7 engine.
- **Lab upgrades (added 30 Dec, Josh's call):** a walk-forward test (tune on a stretch, test on the
  next one it never saw, roll forward), a history check (years needed ≈ (3 ÷ Sharpe)²) and a strategy
  log of every idea tested, marked survived, unproven or died with the reason.

## The insight engine (v1)

Start with about 10 major tokens, one wallet-data provider and two AI models from different providers.

1. **Collect:** top-trader wallet activity, a fear and greed score, price, technical indicators.
2. **Filter:** remove fake "smart" wallets (project teams, wash traders, one-hit winners) using wallet age,
   trade history and links to the token deployer.
3. **Interpret:** both models read the same evidence separately and return typed output.
4. **Doubt:** every insight says why it could be wrong and what would disprove it.
5. **Learn:** log every insight and what happened next. Score the sources. In v1, weights change by hand.

Engine rules:

- Code calculates every indicator, score and price. Models explain numbers and never invent them.
- Model disagreement lowers confidence. Agreement is not proof: models can share the same blind spots.
- State survivorship bias: many wallets took the same risk and lost, and only winners get called "smart".
- State copy lag: by the time a top trader's move is visible, the price may have moved.
- Sentiment is context, never a trade trigger.
- An insight without sources, doubts and a "what would disprove this" line must not be shown.

Suggested insight shape (a starting point, not final):

```ts
type Insight = {
  id: string;
  token: string;
  createdAt: string;
  evidence: { source: string; observedAt: string; summary: string; value?: string }[];
  readings: { model: string; view: "up" | "down" | "unclear"; reasoning: string }[];
  agreement: "agree" | "split" | "unclear";
  doubts: string[];        // at least one
  disprovedBy: string;     // what would prove this wrong
  outcome?: { checkedAt: string; priceThen: string; priceNow: string };
};
```

## System 1 and System 2

These are roles, not products.

- **System 1 acts fast:** plain code, a small trained model, or a typed-decision model such as TypeSafe's Jev.
- *Added 17 Dec:* Valine's own fast layer is called **Pulse**: plain-code chart detectors, watchers, plan
  triggers, the MEV check and the yield and portfolio watches, plus short takes from a fast LLM that is
  off the order path. "Jev" means only TypeSafe's model, still a Phase 4 candidate under the test below.
- **System 2 is slower:** LLMs that plan, explain, review results, spot market shifts and propose new thresholds.
- v1 has no automatic trading, so plain code and System 2 do all the work. System 1 models arrive in Phase 4.
- Pure arithmetic (indicators, limits, arbitrage checks) is always plain code. No LLM in a time-critical path.
- System 2's proposed thresholds are tested on past data and approved by a person before going live.
- Before adding Jev: log about 500 real messages, then compare it with a cheap, fast LLM on accuracy,
  end-to-end latency and the cost of wrong calls.

## Safety rules: never break these

- No private keys anywhere in the backend. API keys stay server-side and out of git.
- Model tools return data or an **unsigned** order preview. They never sign or send.
- Risk rails are on by default: max size per trade, daily loss cap, and a warning above a set share of the wallet.
  *Added 22 Dec:* a kill switch that blocks every order, a refusal of any price over 60 seconds old, and a
  drawdown stop that pauses new trades (not exits) until the user resumes.
  The daily loss cap counts today's realized losses plus open losses on today's buys. A new trade is
  refused if its worst case would pass the cap: its loss at its wrong-if, or the whole trade without one.
- The order builder refuses any order that breaks a rail. No model can override a rail.
  *Decided 17 Dec:* one exemption. A sell into a stablecoin (an exit) takes risk off, so no rail refuses
  it. It is marked on the card and lives inside the rail check, not in any caller.
- Use decimals or integer base units for money, never floats.
- Every suggestion shows its reasoning, what would prove it wrong, and the max loss under the user's limits.

## Planned repo layout

```
valine/
  apps/web/          Next.js app router, PWA, wallet adapter, chat UI, charts
  packages/
    agent/           Claude API client, tool definitions, system prompt
    insight/         wallet + sentiment data, wallet filter, model comparison, doubts, outcome log
    risk/            pure-TS risk rails, the most heavily tested package
    orders/          intent -> typed order -> Jupiter swap or trigger transaction
    market/          Jupiter price/tokens + candle provider wrappers
    db/              Postgres schema for users, limits, journal
  services/trigger/  Rust, Phase 4 only
```

Stack: TypeScript, pnpm workspaces, Turborepo, Vitest, ESLint, GitHub Actions, Vercel, Neon or Supabase Postgres.
Main model: `claude-opus-5-5`, low effort for chat turns and higher for chart reads.
Jupiter routes only on mainnet, so test wallet flows on devnet, then use $1 mainnet trades.

## Build order

| Phase | Build | Done when |
| --- | --- | --- |
| 0 | Monorepo, wallet connect, Jupiter prices, bare chat | Chat can quote a live SOL price |
| 1 | Market Q&A, screenshot reading, doubt in every answer | 5 friends say the answers made sense |
| 1b | Insight engine on about 10 tokens | Every insight shows sources, doubts and what would disprove it, and is logged |
| 2 | Intent parser, order preview, swaps, limit orders, paper mode | A tester places a $1 real trade from a sentence |
| 3 | Risk rails, journal, portfolio, Tokkenly link | No test can build an order that breaks a limit |
| 4 | Voice, Yellowstone trigger engine, live smart-money feed, then perps and the agent vault | After v1 and the legal check |

**Not in v1:** agent vault, any trade the user didn't sign, perps, leverage, memecoin sniping, copy trading,
voice, video links, Yellowstone, Jito.

## The longer vision

Keep v1 from blocking these, but don't build them yet:

- A social-feeling feed of decluttered signals, with a terminal that explains or runs technical analysis.
  (*17 Dec:* the terminal and an attention feed are built; a feed with people's own posts needs X or Farcaster access.)
- Voice and video-link input.
- An agent vault that trades or locks savings under the user's rules, with a kill switch and full audit log.
- Perps, prediction markets, lending, staking and memecoins, all through existing venues.
- Forex and triangular arbitrage were discussed. They are not scheduled.
- Yield on tokenized stocks: borrowing against them, or covered calls. (*17 Dec:* in v1 as paper-only; live overlays stay here.)
- Fast infrastructure: Yellowstone gRPC -> our trigger engine -> Jito bundles, with replay protection and simulation.

## Still open: ask Josh, don't assume

- **Wallet-data provider.** Test Birdeye first; its terms are unchecked. Nansen bars customer-facing display of its
  smart-money holdings and trades, and its inflow data needs approval:
  https://docs.nansen.ai/guides/redistribution-guide
- **Fear and greed source**, and its terms of use.
- **Second AI model**, and a monthly cost limit for data and model calls.
- **What "several AI models" means.** Comparing their readings of the same evidence is an assumption.
- **Who signs in Phase 4**, once the agent vault exists.
- **Legal:** whether suggesting trades counts as investment advice in Nigeria. Needs a fintech lawyer before launch.

## Source documents

Private to Josh's account. If you can't open them, ask him to paste the part you need.

- Valine v1 plan: https://claude.ai/artifact/YJJwJJ8DRcjMZX2GuPAvz8
- Trading super-app architecture: https://claude.ai/artifact/VXcQa3BMbqzWeGL6r5i14b
