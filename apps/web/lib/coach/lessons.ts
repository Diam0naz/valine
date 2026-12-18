// The learning path: short lessons, each ending in a task done on the live terminal. A lesson is
// complete when the app sees you did it, not when you click "done". Pure: the check reads a
// summary of app state, so the tests can run it.
import type { CallId } from "./process.ts";

export interface LessonState {
  /** visible panes: symbol and timeframe */
  panes: { symbol: string; timeframe: string }[];
  /** the trader's own horizontal lines, any chart */
  myLevels: number;
  drills: number;
  contextToday: boolean;
  /** filled buys carrying the trader's calls */
  plannedTrades: number;
  /** filled exits into stablecoins */
  exits: number;
  reviews: number;
  /** attention topics read */
  topicsRead: number;
  /** lab backtests run, distinct rules tested, any run with doubled-or-more costs */
  labRuns: number;
  labRules: number;
  labCostTested: boolean;
  /** Pulse signals with a settled paper result */
  recordsSettled: number;
  /** filled buys with an entry price, for the comparison with holding SOL */
  buysScored: number;
}

export interface Lesson {
  id: string;
  title: string;
  /** which of the five calls it trains, if any */
  call?: CallId;
  teach: string[];
  task: string;
  /** what to ask the agent for a deeper explanation */
  explain: string;
  check: (s: LessonState) => boolean;
}

// The lessons from "testing" on (overfitting, drawdown, costs, fading edges, beating buy-and-hold) follow
// Revelio Trading's AI trading contest (github.com/Revelio-Trading/ai-trading-contest).
export const LESSONS: Lesson[] = [
  {
    id: "read-chart",
    title: "Read a chart on two timeframes",
    teach: [
      "Each candle is one period: the body runs from open to close, the wicks show the high and low. Green closed higher than it opened, red lower.",
      "The same token can be in an uptrend on 1h and a downtrend on 1d. The higher timeframe sets the direction; the lower one times the entry.",
    ],
    task: "Put one token on two panes: one on 1h, one on 4h or 1d.",
    explain: "Teach me to read candles and why traders check a higher timeframe first. Use the chart on my screen as the example.",
    check: (s) => s.panes.some((a, i) => s.panes.some((b, j) => i !== j && a.symbol === b.symbol && a.timeframe !== b.timeframe)),
  },
  {
    id: "levels",
    title: "Mark support and resistance",
    call: "wrongIf",
    teach: [
      "Support is a price where buyers stepped in before: the chart turned up there. Resistance is where sellers did. The more times price turned at a level, the more it matters.",
      "Levels are where your wrong-if and your targets come from: a buy is wrong if price breaks the support it was based on.",
    ],
    task: "Draw a horizontal line yourself at a level the chart turned at more than once.",
    explain: "Explain support and resistance using the active chart: show me where price turned more than once and why those levels matter.",
    check: (s) => s.myLevels > 0,
  },
  {
    id: "call-first",
    title: "Call it first, then compare",
    call: "thesis",
    teach: [
      "Before you look at anyone's analysis, the app's included, make your own read: trend and two levels. Then compare.",
      "Where you agree, you've learnt to see it. Where you don't, the difference is the lesson. This is the habit that makes the app's 80% teach you instead of replace you.",
    ],
    task: "Do one call-it-first drill below.",
    explain: "Why is it useful to make my own chart read before seeing an analysis? How should I use the differences?",
    check: (s) => s.drills > 0,
  },
  {
    id: "context",
    title: "Make the context call",
    call: "context",
    teach: [
      "Not every day is a trading day. Extreme fear or greed, a big SOL move, or being down on the day all make mistakes more likely.",
      "Trading smaller or sitting out are decisions too, and often the right ones.",
    ],
    task: "Make today's context call: trade, smaller or sit out (on any order card, or ask for a context read).",
    explain: "Give me today's context read and teach me how you weigh Fear & Greed, SOL's trend and my own drawdown.",
    check: (s) => s.contextToday,
  },
  {
    id: "plan",
    title: "Plan a trade: thesis, wrong-if, size",
    call: "size",
    teach: [
      "Write what you expect and why. Pick the price that proves you wrong. Then size from what you'd lose there: 1% of a $1,000 account with a 5% stop is a $200 position, because 5% of $200 is $10.",
      "Sizing from risk means a wide stop gives a small position and a tight stop a bigger one. You lose the same amount either way.",
    ],
    task: "Place a paper buy with all four calls made on the order card.",
    explain: "Walk me through sizing a trade from risk with a real example on the token I'm looking at.",
    check: (s) => s.plannedTrades > 0,
  },
  {
    id: "attention",
    title: "Attention is a reason to look, not to buy",
    teach: [
      "When everyone is talking about a token, price has often moved already. Coverage the price isn't confirming is noise more often than signal.",
      "Use the Attention feed to decide what to study, then run the five calls like any other trade.",
    ],
    task: "Read three topic briefs in the Attention tab.",
    explain: "How should I use social attention and news when trading, and when does hype hurt?",
    check: (s) => s.topicsRead >= 3,
  },
  {
    id: "protect",
    title: "Protect capital first",
    teach: [
      "Your first job is to stay in the game. Know where you'd move to stables before you need to, and do it without debate when your rules say so.",
      "Pulse watches for drawdowns and crashes and prepares the exit; deciding to take it is yours.",
    ],
    task: "Do a paper exit to USDC from the Portfolio tab.",
    explain: "Teach me when to cut losses and move to stables, and how to set rules so I don't panic.",
    check: (s) => s.exits > 0,
  },
  {
    id: "review",
    title: "Review: grade the decision, not the result",
    call: "review",
    teach: [
      "A loss that followed your plan is a good trade; a win that broke it is a warning. Results are noisy; process is what you control.",
      "One honest line per trade, kept up for a month, will teach you more than any indicator.",
    ],
    task: "Review one trade in the Journal.",
    explain: "How do I review my trades well? Look at my journal and show me what to focus on.",
    check: (s) => s.reviews > 0,
  },
  {
    id: "overfit",
    title: "Testing: the past you fitted always looks good",
    teach: [
      "Adjust a rule until it fits old prices and it will look brilliant on them. That's overfitting, and it's why great-looking backtests fail live.",
      "So test in two parts: fit on older years, then judge only on years the rule never saw. In the AI contest, the strategy that looked best on its training years made 59% a year there and 35% on the unseen ones.",
    ],
    task: "Run a backtest in the Lab and compare its fitted and unseen columns.",
    explain: "What is overfitting, and how do fitted vs unseen years in a backtest protect me from it? Use my last Lab result if I have one.",
    check: (s) => s.labRuns > 0,
  },
  {
    id: "calmar",
    title: "Return isn't the score: divide by the worst fall",
    call: "size",
    teach: [
      "More return often just means more risk. Score a rule by its yearly return divided by its biggest drawdown (the Calmar ratio): it rewards return you can actually sit through.",
      "A rule that made 44% a year but fell 56% on the way lost the contest to one that made 13% with a 14% fall. You can always trade a calmer rule bigger; you can't make a 56% fall smaller after the fact.",
    ],
    task: "Test two different rules in the Lab and compare their Calmar.",
    explain: "Why judge a strategy by return divided by max drawdown rather than by return? Compare the rules I tested in the Lab.",
    check: (s) => s.labRules >= 2,
  },
  {
    id: "costs",
    title: "Costs eat small edges",
    teach: [
      "Every trade pays fees, spread and price impact. A rule that trades often on small moves can be wiped out by costs that look tiny per trade.",
      "Always test with costs higher than you expect: if the edge only survives at the cheapest costs, it isn't one.",
    ],
    task: "Rerun a backtest in the Lab at 2x or 4x costs.",
    explain: "How do trading costs change a strategy's results, and what costs should I assume for swaps on Solana?",
    check: (s) => s.labCostTested,
  },
  {
    id: "decay",
    title: "Edges fade: keep score even when you don't trade",
    call: "review",
    teach: [
      "A setup that worked can stop working when the people or flows behind it change. The danger is trading it long after.",
      "Pulse keeps a paper record of every signal, taken or not, and pauses a kind of signal while its recent paper results add up to a loss. Read it before you trust an alert.",
    ],
    task: "Let Pulse settle ten paper results, then read the Track record in the Pulse tab.",
    explain: "What is alpha decay, and how does Pulse's track record and safety switch help me notice it?",
    check: (s) => s.recordsSettled >= 10,
  },
  {
    id: "hold",
    title: "Beat holding, or just hold",
    teach: [
      "Every strategy has a free alternative: buy and hold. If your trades don't beat simply holding SOL over the same time, by return and by how far they fell, trading cost you money and attention.",
      "That's not failure. It's information about where your edge is, and isn't.",
    ],
    task: "Make three paper buys, then read \"You vs holding SOL\" below.",
    explain: "Have my trades beaten simply holding SOL? Look at my journal and be honest.",
    check: (s) => s.buysScored >= 3,
  },
];
