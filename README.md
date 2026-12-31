# Valine

Spot trading on Solana by chat: ask about a token or drop a chart screenshot, get an explained
trade idea, and place a Jupiter swap that respects your limits. You sign every trade.
An Anchor program and a Next.js web app in one pnpm monorepo.

## Phase 0

- [x] Monorepo: Anchor program + pnpm workspace (`apps/*`, `packages/*`)
- [x] Wallet connect (Solana wallet adapter; Phantom, Solflare, Backpack via Wallet Standard)
- [x] Chat that quotes a live SOL price (Gemini, Claude fallback, + a `get_sol_price` tool)

## MVP (v1)

- [x] Chart panel beside the chat: Binance public candles, lightweight-charts 4.2 (ported from attention-fi)
- [x] Chat tools: Jupiter token info and prices, chart screenshot reading; every idea says what would prove it wrong
- [x] Chat to order: preview card (amounts, price impact, fee, route); nothing runs until Confirm, and live trades are signed in your wallet
- [x] Risk rails (`packages/risk`): max per trade, daily cap, wallet-share warning; on by default, editable
- [x] Paper mode on by default: same flow, simulated fills, no signing
- [x] Optional referral fee on Jupiter orders
- [x] Trade journal with a "why" note per order (browser storage)

Later: limit orders, Postgres, Tokkenly.

## Layout

```
programs/valine/     Anchor program (Rust, LiteSVM tests)
apps/web/            Next.js app: chart + chat + journal, /api/chat, /api/order, /api/execute, /api/wallet
packages/price/      @valine/price: live SOL/USD (Jupiter, CoinGecko fallback)
packages/risk/       @valine/risk: pure, unit-tested risk rails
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

## The chart

**Styles:** candles, hollow candles, Heikin Ashi, bars (OHLC), line, step line, area and baseline
(`apps/web/lib/chart/styles.ts`), from the Style menu or the chat.

**Indicators:** 28 in five groups, up to 8 per chart, each with its own length
(`apps/web/lib/chart/analysis.ts`; the newer ones are in `indicators-more.ts`):
- Averages: EMA, SMA, WMA, HMA, DEMA, TEMA, ZLEMA, KAMA, ALMA, VWMA, VWAP
- Bands: Bollinger, Keltner, Donchian
- Trend: Supertrend, Parabolic SAR, Ichimoku, ADX with +DI and -DI
- Momentum: RSI, MACD, Stochastic, Stochastic RSI, CCI, Williams %R, ROC
- Volume and volatility: MFI, OBV, ATR

**Smart refresh** (`apps/web/lib/chart/scheduler.ts`, the ⚡ button): live redraws go through
one scheduler for the whole page.
- Ticks that land in the same frame are merged into one redraw.
- Only the newest bars are sent to the chart, indicators included; before, every indicator was
  redrawn in full once a second.
- The chart you're using redraws every frame. The other charts on screen keep up while chart work
  is cheap, and slow to 4 or 1 redraws a second when a frame of it gets expensive (measured, not
  guessed).
- Charts off screen or in a hidden tab rest, and catch up in one go when you come back.

The ⚡ meter shows frames a second, chart work per frame, live updates merged or held back, and
how many charts are resting. It can switch Smart refresh off to compare.

## How the chat works

`/api/chat` answers with the best free model for each message, chosen as it comes in
(`apps/web/lib/models`):

1. **Which models:** every provider with a key on the server lists its models live, every 15
   minutes. Gemini's Flash models (Pro is paid and left out unless `GEMINI_ALLOW_PAID=1`),
   OpenRouter's zero-priced models with tool calling (`OPENROUTER_API_KEY`), Groq's free-tier
   models (`GROQ_API_KEY`) and NVIDIA's hosted chat models (`NVIDIA_API_KEY`, 40 requests a minute).
   OpenRouter and Groq get a slim request (the tools a message needs and the instructions for them),
   because their free tiers count tokens per minute. When a list can't be read, a short built-in list stands in. Claude
   (`claude-opus-5-5`, paid) is last, only when `ANTHROPIC_API_KEY` is set.
2. **Which one answers:** each message is a quick ask, an analysis (backtests, setups, levels,
   strategy, "why", long messages) or one with pictures. Analysis goes to the strongest model,
   quick asks weigh speed more, and pictures go only to models that can see. Strength is read
   from the model's name (size, tier, version); speed and reliability come from its real answers.
3. **When one fails:** the next one is tried, up to five in 105 seconds. A failed model rests: a
   few minutes when busy or rate limited (as long as the provider asks), six hours when the key
   has no free quota for it, an hour for the whole provider when its key is refused.
4. **What the user sees:** plain words ("The assistant is busy right now..."), never key names;
   the details go to the server log. `GET /api/chat/models` shows the ranking and each model's
   record, with names only.

The health record lives in the server process, so a fresh instance starts from scratch.

Both providers get the same system prompt and tools (`apps/web/lib/tools.ts`):
`get_token_info` (Jupiter Tokens and Price APIs), `get_sol_price` (`@valine/price`) and
`propose_order` (see below). Quoted prices come from these tools, with their time. A chart
screenshot dropped into the chat goes to the model with the newest message (Gemini vision,
Claude as fallback). The response is `{ reply, provider, model, focus, orders }`, and the chat
shows the model name under each reply. API keys stay on the server.

**Backtests and pictures in the chat (31 Dec):** `run_backtest` runs the Lab's own test (single, walk-forward
or compare) from the chat, through `runLab` in `apps/web/lib/lab/run.ts`, which `/api/lab` also uses. The
chat reports the numbers after costs, the luck and history checks and the strategy log's verdict; the
browser counts each variant for the luck check and writes the log entry. `read_strategy_log` reads the
log the browser sends (newest 30 entries). Replies can carry pictures: `show_chart` asks the browser for
a snapshot of a pane after the reply's drawings are on it, and a backtest's result curve is drawn under
the reply (`apps/web/lib/chat-pictures.ts`). A backtest never proposes an order by itself.

## How trading works

1. **Ask.** "Buy $10 of SOL" makes the model call `propose_order`. The server sizes it (USD or
   token amount; buys pay USDC by default), prices it with Jupiter's Price API, checks the risk
   rails, and asks Jupiter's `/swap/v2/order` for a quote **without a taker**, so no transaction
   exists yet. The chat shows a preview card: amounts, price, price impact, fee, route, warnings,
   and an editable "why" note.
2. **Confirm.** `/api/order` checks the rails again with today's spend and asks for a fresh order.
   If the price moved more than 2% from the preview, the card shows the new numbers and asks again.
   - **Paper mode (default):** the fresh quote is recorded as a simulated fill. Nothing is signed or sent.
   - **Live mode:** Jupiter returns an unsigned transaction; your wallet shows it and you approve
     or reject it. `/api/execute` forwards the signed bytes to Jupiter's `/swap/v2/execute`.
     The server never holds keys and cannot sign.
3. **Journal.** Every confirmed order is saved with its "why" note in this browser (localStorage).

Going live is a ladder (see below), and every step up asks for confirmation first. Trading is on
Solana mainnet through Jupiter.

### Risk rails

`packages/risk` holds pure functions with unit tests (`pnpm --filter @valine/risk test`).

| Rail | Default | Effect |
|---|---|---|
| Kill switch | off | **STOP** in the menu bar: one tap blocks every order, exits included. Turning it off asks first |
| Stale price | 60 s | An order whose price is over 60 seconds old is refused, at quote time and again at `/api/execute` (sign late and you re-quote) |
| Max per trade | $50 | Order refused above it |
| Daily loss cap | $50 | Order refused if today's losses plus its worst case would pass the cap (resets at local midnight) |
| Drawdown stop | $150 | Once the account is this far below its best point, new trades are refused until you resume in Settings; exits still work |
| Wallet share | 20% | Warning when one trade is above this share of the wallet's mainnet value |

The rails run when the chat builds an order, in the browser on the card, and on the server at
Confirm. Paper and live are counted separately. Change them under the PAPER/LIVE badge in the
header. Limits and the journal live in the browser for now, so they are per device.

### Go-live ladder

Paper, then **Live, small** (real trades at a tenth of every dollar limit), then **Live, full**.
Steps unlock by track record and never start on their own: you pick the step and confirm it.

| Step up to | Needs |
|---|---|
| Live, small | 20 paper trades, 5 of them closed |
| Live, full | 50 paper trades, 15 closed, and 10 closed live trades at the small step |

Settings shows the likely range of your true win rate (a 95% Wilson interval), which is wide with
few trades on purpose. If live results drift clearly below paper (after 10 closed live trades, even
the top of the live range is under the paper win rate), Valine steps down one level by itself and
says why. The server applies the step's limits from the step the browser sends; a browser that sends
only `paper: false` gets the small step, never full limits. Logic: `packages/risk/src/ladder.ts`.

### Market mood

Each chart shows the market's mood on its timeframe, and every order card shows the token's daily
mood: **trending** (up or down), **sideways**, **choppy** or **crash**. It comes from the efficiency
ratio (net move over path) and volatility over 20 bars, each ranked against the token's own past year,
so "trending" means trending for that token. The label changes only after two matching readings in a
row. An order card warns when a buy doesn't suit the mood (into a crash, against a downtrend, in a
choppy market). Logic: `packages/mood`.

### Luck check (Lab)

Every rule variant tested in the Lab (rule, settings, token, costs, safety switch and split) is counted
on this device, and the bar a result has to clear rises with each one: the deflated Sharpe ratio
(Bailey and López de Prado, 2014). A single test shows its yearly Sharpe, the bar, the variants
tried, and "Passes the luck check" (95% or more) or "Could be luck". Logic: `apps/web/lib/lab/luck.ts`.

### Walk-forward test, history check and strategy log (Lab)

- **Walk-forward test:** tune on 2 years, test on the next 6 months the rule never saw, roll forward to
  today (1 year / 3 months, then 6 / 2 months, when the history is shorter; at least 3 test windows).
  A preset is tuned over its robustness values on each tuning stretch only; a custom rule is tested as
  it is. The test stretches are chained into one account, with fees and spread paid in every window,
  against holding over the same days. Logic: `apps/web/lib/lab/walkforward.ts`, mode `walkforward` in
  `/api/lab`.
- **History check:** years of unseen data a result needs before its score means much,
  about (3 ÷ yearly Sharpe)² (Harvey, Liu and Zhu, 2016): a Sharpe of 1 needs 9 years, 2 needs 2.25.
  Shown under single and walk-forward results. Logic: `historyCheck` in `apps/web/lib/lab/luck.ts`.
- **Strategy log:** every idea tested on this device (rule, settings, token), marked survived,
  unproven or died with the reason, newest first, with a note field and "Review with the coach".
  Survived needs walk-forward plus the luck and history checks. Logic: `apps/web/lib/lab/log.ts`.
- **Per trade (31 Dec):** results show profit per round trip, average win against average loss
  (and how many losses one win pays for), and the win rate needed to break even, with one line on
  which kind of rule it is: one that wins rarely but big, or one that wins often but loses more than
  it makes. Logic: `tradeStats` in `apps/web/lib/lab/engine.ts`.

### Referral fee

Set `JUPITER_REFERRAL_ACCOUNT` and `JUPITER_REFERRAL_FEE_BPS` (50-255, default 50) to add
Valine's fee to every order. Before that pays out, the referral account must exist, along with
its token accounts for the fee mints (at least SOL and USDC), created with the Jupiter Referral
dashboard or `@jup-ag/referral-sdk`. While the account isn't initialized, Jupiter rejects orders
that name it, so Valine retries without the fee and logs a warning. Jupiter keeps 20% of the fee.

### Chart

Candles come from Binance's public REST and websocket APIs (no key), as `<SYMBOL>USDT` pairs. The
chart follows the token the chat looks up; tokens without a Binance market show a note and can still
be quoted and traded through Jupiter. Where `api.binance.com` is blocked (the US among other
regions), the chart falls back to Binance's market-data mirror (`data-api.binance.vision`). The chart
also draws pending watch levels and the entry and "wrong if" levels of recent trades in that token.


**Scrolling and zoom (31 Dec):** the mouse wheel zooms at half the library's speed (5% a notch, at
most 8% per event, anchored on the pointer) and pans horizontally at under half its speed. The view
stops at the oldest loaded bar, so no blank space opens on the left, and allows empty space right of
the latest bar of up to 30% of the view (at least 8 bars) for drawing levels ahead. Logic:
`apps/web/lib/chart/viewport.ts`.

**Steadier chart and comparing (31 Dec):** the price axis holds still while the bars on screen fit
it and fill at least 60% of it, grows just enough when they don't, and refits after a far jump.
Comparing no longer uses the library's percentage axis (which re-based both lines to the first bar on
screen at every scroll): the other token is scaled to meet this one at a fixed bar, marked with a dot
(the left edge of the view when the comparison started; "restart here" moves it). The axis stays in
this token's price, so drawings line up; the legend and the other token's label read % change since
that bar. Legend values keep their width, so the row doesn't shift as the crosshair moves.
Logic: `apps/web/lib/chart/steady.ts`.
### Chart analysis by chat

The chat knows which pair and timeframe are on screen (sent with each message). "Do technical
analysis on this chart" calls `analyze_chart`: 300 Binance candles, read with the attention-fi
terminal's indicator code (`lib/chart/indicators.ts`): trend from EMA 20/50/200, RSI 14, MACD, ATR,
Bollinger %B, volume, and support/resistance from clustered swing highs and lows. Then
`update_chart` draws on the live chart: labelled levels, and indicators (EMA, SMA, Bollinger, VWAP,
RSI, MACD; oscillators in bands under the candles). It can also switch the pair or timeframe. The bar
above the chart lists what the chat drew, with remove and Clear.

### Markets

The home screen (switch with **Markets / Terminal** in the menu bar). It lists Solana's verified tokenized
stocks from Jupiter's `stocks` category (xStocks, Ondo, Backpack and others) next to the real share price
from Finnhub, and shows the gap: token price ÷ share price − 1.

- **Live gap:** the US market is in its regular session, the share price is under 15 minutes old and the
  pool holds at least $25K. Only these count in the summary.
- **Market closed:** the gap is drift from the last close, not something to trade against.
- **Thin pool:** under $25K of liquidity. Hidden by default.
- **Check ratio:** a gap over 25%, which usually means the token doesn't track one share (a split, a
  dividend ratio or a wrong match). Left out of counts and sorts.
- **No price:** no `FINNHUB_API_KEY`, not priced yet, a pre-IPO token or no listed share.

Filters: stocks or ETFs, starred tokens, issuer, gap direction and size, live gaps only, hide thin pools.
Stars and filters stay in the browser. **Trade** charts the token in the terminal and fills the chat with
"Buy $10 of …", so the order card, the risk rails and your signature all still apply. Nothing trades from
this page. Finnhub's free key quotes one symbol per call, so share prices are cached and fill in about 20
at a time; a cold server takes a few minutes to price the whole table. Logic and tests live in
`apps/web/lib/markets/`.

### Watchers

"Tell me if SOL drops below $180 and have a $20 buy ready" sets a watch (the `create_watch` tool).
Watches are saved in the browser and check Jupiter prices every 20 seconds while Valine is open. Each
fires once: a toast, an optional browser notification, and, if it carries an order, a preview card
under Watchers. That card runs the same risk checks and still needs Confirm (and, live, a signature).
Nothing trades on its own. A watch the price has already crossed is refused. `/api/prices` caches
prices for 15 s (keyless Jupiter allows about one call per two seconds) and serves the last price for
up to five minutes when Jupiter throttles.

### Journal review

Each filled trade keeps its mint, entry price, thesis and invalidation. When the chat passes an
`invalidationPrice`, the journal checks it against the live price: "Thesis holds" or "Invalidated"
(sticky once seen), plus P&L since entry. "Review my trades" in chat (`review_trades`) does the same
for the last 30 trades and summarises them.

### Model timeouts

Each Gemini call is capped at 30 s and a whole Gemini turn at 70 s; a model that hangs or is
overloaded is skipped for five minutes. Then Claude answers, so `/api/chat` allows 120 s.

