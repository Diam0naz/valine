# Code vs context: alignment

Compares the code with [docs/context.md](context.md), concept by concept. context.md is the source of
truth. Each gap has a status. Last reviewed 17 Dec 2026, after the first alignment pass.

Status: **done** fixed in code · **decided** settled by Josh and written into context.md · **open** needs
a decision (listed under "Still open" in context.md) · **later** fine for now, revisit at the phase named.

## 1. Product core

| Concept | Code today | Status |
| --- | --- | --- |
| Insight engine (collect → filter → two models → doubt → learn, typed `Insight`, outcome log) | **Not built.** Pieces exist as evidence: price, indicators and levels (`lib/chart/analysis.ts`), Fear & Greed and attention (`lib/social`), one model per answer, a "what would prove this wrong" line in chat | **open**: next build, blocked on the wallet provider and second model |
| Top-trader wallet activity, fake-wallet filter | None | **open**: provider (Birdeye first; Nansen restricted) |
| Two models from different providers, compared | Gemini first, Claude as fallback; never compared. No Anthropic key on the server | **open**: second model and monthly cost limit |
| Main model `claude-opus-5-5` | Gemini chain, Claude fallback | **open** (with the model question) |

## 2. Engine rules

| Rule | Code today | Status |
| --- | --- | --- |
| Code calculates every number; models never invent them | Held throughout (indicators, levels, confidence, sizing, yields, rails) | ok |
| Sentiment is context, never a trade trigger | Attention briefs no longer offer any order: they offer a chart read, an alert, a plan built on the user's own calls, or wait (`lib/social/model.ts`, tested) | **done** |
| Learn: log every insight and what happened next; score the sources | First block in place: Pulse keeps a paper record of every directional chart signal, scores it 12 bars later after costs, and pauses a kind of signal whose last 20 paper results sum to a loss (`lib/pulse/record.ts`, after the AI trading contest's safety switch). Not yet for insights: there are none to log | partly done |
| Insight needs sources, doubts, "what would disprove this" | Chat and attention briefs carry wrong-if lines and sources; no explicit `doubts[]` yet | later (with the insight engine) |
| Survivorship bias and copy lag stated | No smart-wallet data yet | later |
| Fear & greed source and terms | alternative.me, CoinGecko trending and news RSS in use; terms unchecked | **open** |

## 3. System 1 / System 2

| Concept | Code today | Status |
| --- | --- | --- |
| "Jev" is TypeSafe's model, Phase 4 | Valine's own fast layer renamed **Pulse** everywhere (code, UI, prompts, `/pulse` command, `/api/pulse`). Env vars accept `PULSE_*`, old `JEV_*` still read. The browser storage key stays `valine.jev` so users keep their plans | **done** / **decided** |
| No LLM in a time-critical path | Detectors, rails and checks are plain code; LLM takes are off the order path | ok |
| No automatic trading in v1 | Plans, watches, protection and live lab rules only prepare unsigned cards | ok |
| Thresholds tested on past data, approved by a person | The Lab (`lib/lab`) backtests rules on daily history: fitted vs unseen years, costs, a look-ahead check, Calmar vs buy-and-hold. Binance gives SOL back to 2020; where Binance is blocked, on-chain history is months only, and the Lab says so. Pulse's detector thresholds aren't run through it yet | partly done |

## 4. Safety rules

| Rule | Code today | Status |
| --- | --- | --- |
| No keys in the backend; model tools return data or unsigned previews | Held | ok |
| Rails: max size, daily **loss** cap, wallet warning | `@valine/risk` now has a daily loss cap (realized losses today + open losses on today's buys, net of gains) in place of the spend cap. A trade is refused if its worst case (loss at its wrong-if, else the whole trade) would pass the cap. Default $50 | **done** |
| Builder refuses any order that breaks a rail | Held, with the decided exit exemption inside `checkTrade` (so no caller applies it differently). Server, order card and batch all use the same check | **done** / **decided** |
| Money as decimals or integer base units | Rails, the order builder, sizing (chat orders, coach sizing, exit legs), batch quotes and new journal entries use `bigint` micro-dollars, raw token units and 12-decimal prices (`packages/risk/src/money.ts`). Floats from APIs are converted once at the edge. Older journal entries are converted from their display numbers | **done** for sizing, rails and the journal |
| ↳ remaining floats | Display values, yield overlay income, portfolio allocation percentages, watch levels and the journal review's entry price are still JS numbers. None feeds a rail or an order amount | later |
| Every suggestion shows reasoning, wrong-if and max loss | Every order card has a Max loss row (at the wrong-if, or "the whole trade"), with today's loss against the cap; `propose_order` returns it to the agent | **done** |

## 5. Scope

Decided 17 Dec: keep everything built, and widen v1 (written into context.md).

| Built | Status |
| --- | --- |
| Desktop terminal with a narrow layout | **decided**; PWA manifest and Mobile Wallet Adapter still to do |
| Yield layer, paper only | **decided** |
| Attention feed, context only | **decided** |
| Curated feed of quality-gated Solana tokens | **decided**; memecoin sniping and launchpads stay out |
| MEV guard, portfolio protection, coach | ok |
| Backtest lab, live three-average rule (spot, long-only, user signs), Pulse safety switch | ok: inside the v1 rules. Third-party notice in THIRD_PARTY_NOTICES.md |
| Markets page (22 Dec): tokenized stocks vs the real share price, in `lib/markets` (pure, tested) and `/api/markets` | **decided**; gap history and a chat tool for it not built yet |
| Kill switch, stale-price block, drawdown stop (22 Dec), in `@valine/risk`, run in the browser and on the server | **decided** |
| Go-live ladder (22 Dec): paper, live small, live full; unlocks by paper record, user confirms, steps down on drift | **decided** |
| Market mood (22 Dec): `@valine/mood`, on charts and order cards | **decided**; not yet passed to the chat model or the Lab's rule picker |
| Luck check (22 Dec): deflated Sharpe in the Lab, trials counted per device | **decided** |

## 6. Missing from the v1 plan

| Item | Phase | Status |
| --- | --- | --- |
| Insight engine with insight log and outcome checks | 1b | **open** |
| Tokkenly ramp link | 3 | **done**: "Add funds" link in the wallet bar, shown once `NEXT_PUBLIC_TOKKENLY_URL` is set (URL not known yet) |
| Limit orders (Jupiter trigger) | 2 | later |
| Postgres for users, limits, journal (localStorage today) | 3 | later |
| Package layout, Turborepo, Vitest, ESLint (code in `apps/web/lib`, tests on `node --test`) | 0 | later |
| PWA manifest, Mobile Wallet Adapter | 0 | later |
| Legal check on investment advice in Nigeria | before launch | **open** (lawyer) |
