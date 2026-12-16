# Yield layer (draft, not scheduled)

Status: idea capture from Josh's voice note, 16 Dec 2026. Needs its own design pass
before any code. Nothing here is verified yet.

## The idea, in Josh's words

> Apple, Tesla, SpaceX, tokenized equities on Solana: we can borrow liquidity against
> them, and we can construct an entire portfolio of various structured products [...]
> yield overlays over a pretty robust equity portfolio. We have 90 plus names through
> Sunrise, xStocks (probably over 100 at this point), and Ondo with their tokenized
> equity product offering. We're giving people the tools to construct a portfolio that
> not only lets them express a spot opinion, but do so while creating a yield overlay,
> which is very rare.

(The transcript said "XSOX"; read as xStocks. Name counts are from the note, not checked.)

## How it extends Valine

Today: chat -> spot order card -> user signs. The yield layer adds a second line to
each position: what the holding earns while you hold your view.

    "Buy $500 of TSLA and earn on it"
      -> spot order card (as today)
      -> overlay card: options below, each with yield, what you give up, worst case

## Overlay ladder (lowest risk first)

| # | Overlay | Yield source | What you give up | Main risk |
|---|---------|--------------|------------------|-----------|
| 1 | Lend the tokens | Borrowers on a lending market | Nothing on price | Protocol / smart-contract risk |
| 2 | Covered call | Option premium (RFQ, Olive-style) | Upside above strike | Capped gains, counterparty / settlement |
| 3 | Cash-secured put | Option premium | Cash locked until expiry | Forced buy at strike |
| 4 | Borrow USDC against stocks, park in stable yield | Spread between stable yield and borrow rate | Nothing, until it goes wrong | Liquidation; weekend / after-hours oracle gaps |

Ship in that order. Each step reuses the one before.

## Rules that carry over

- The user signs every transaction. No custody, no standing permissions in v1.
- Risk rails grow new limits:
  - max LTV, and a liquidation-price line on every borrow card
  - no new borrowing while the stock market is closed (Zona, a Crypto World's Fair winner, does this)
  - max share of portfolio in overlays
- Every overlay card shows: yield, what you give up, worst case, and "what would prove this wrong".
- The journal splits P&L into spot move vs overlay income.
- Paper mode simulates overlays first.

## Open questions (answer before building)

1. **Who can hold these?**
   - Tokenized equities are usually closed to US persons and some other jurisdictions; check xStocks, Ondo and Sunrise terms.
   - This decides who Valine can serve at all.
2. **Which venues exist today on Solana?**
   - Which lending markets accept tokenized equities as collateral, at what LTVs?
   - Who quotes options on them? Olive's RFQ is one candidate.
   - Check live, not from memory.
3. **Pricing:** which oracle covers each name, and what happens on weekends, earnings gaps and halts?
4. **Routing:** are these tokens routable on Jupiter today? Spot via the existing order flow would be step 0.
5. **Regulation:** is presenting a covered call or a borrow as a one-tap "yield overlay" financial advice or a structured product in the target markets?
6. **Revenue:**
   - The referral fee on spot works today.
   - Do lending and options venues offer referral or integrator fees?

## First step when this is picked up

Read-only: for tokenized equities already in the connected wallet, show what each
could earn (lend APY, indicative call premium) and the risk of each. No new
transactions. That tests demand before any execution work.
