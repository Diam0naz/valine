// Portfolio protection and rebalancing. Pure: holdings in, plans and alerts out. Nothing here
// trades: a plan becomes a batch of quotes the user signs at once (one wallet prompt), and Jev's
// danger checks only alert and pre-build the exit. Shared by the browser and the tests.

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const STABLE_MINTS = new Set([USDC_MINT, USDT_MINT, "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo" /* PYUSD */]);

/** A sell into a stablecoin: it reduces risk, so the size and daily rails don't apply to it. */
export const isExit = (inputMint: string, outputMint: string) => STABLE_MINTS.has(outputMint) && !STABLE_MINTS.has(inputMint);

/** Kept back on every SOL exit so the wallet can still pay fees. */
export const SOL_GAS_RESERVE = 0.02;

export type Bucket = "stable" | "sol" | "major" | "stock" | "alt";
export const BUCKETS: Bucket[] = ["stable", "sol", "major", "stock", "alt"];
export const BUCKET_LABEL: Record<Bucket, string> = { stable: "Stables", sol: "SOL & LSTs", major: "Majors", stock: "Stock tokens", alt: "Alts & memes" };

/** SOL liquid staking tokens count as SOL exposure. */
const SOL_LIKE = new Set(["mSOL", "JitoSOL", "jupSOL", "bSOL", "INF", "JSOL", "hSOL", "dSOL", "bbSOL"].map((s) => s.toUpperCase()));
const MAJORS = new Set(["JUP", "JTO", "PYTH", "RAY", "WBTC", "CBBTC", "WETH", "ETH", "BTC", "ORCA", "W", "HNT", "RENDER", "TNSR", "KMNO", "DRIFT"]);

export interface Holding {
  mint: string;
  symbol: string;
  amount: number;
  usd: number;
}

export function bucketOf(h: Pick<Holding, "mint" | "symbol">, stockMints: ReadonlySet<string> = new Set()): Bucket {
  const sym = h.symbol.toUpperCase();
  if (STABLE_MINTS.has(h.mint) || ["USDC", "USDT", "PYUSD", "USDS", "USDG"].includes(sym)) return "stable";
  if (h.mint === SOL_MINT || sym === "SOL" || SOL_LIKE.has(sym)) return "sol";
  if (stockMints.has(h.mint)) return "stock";
  if (MAJORS.has(sym)) return "major";
  return "alt";
}

export type Targets = Record<Bucket, number>;
export const PRESETS: Record<"defensive" | "balanced" | "aggressive", Targets> = {
  defensive: { stable: 60, sol: 20, major: 10, stock: 10, alt: 0 },
  balanced: { stable: 30, sol: 35, major: 15, stock: 10, alt: 10 },
  aggressive: { stable: 10, sol: 40, major: 20, stock: 10, alt: 20 },
};

export interface Allocation {
  total: number;
  byBucket: Record<Bucket, { usd: number; pct: number; holdings: Holding[] }>;
}

export function allocate(holdings: Holding[], stockMints?: ReadonlySet<string>): Allocation {
  const byBucket = Object.fromEntries(BUCKETS.map((b) => [b, { usd: 0, pct: 0, holdings: [] as Holding[] }])) as Allocation["byBucket"];
  let total = 0;
  for (const h of holdings) {
    if (!(h.usd > 0)) continue;
    const b = byBucket[bucketOf(h, stockMints)];
    b.usd += h.usd;
    b.holdings.push(h);
    total += h.usd;
  }
  for (const b of BUCKETS) {
    byBucket[b].pct = total > 0 ? (byBucket[b].usd / total) * 100 : 0;
    byBucket[b].holdings.sort((x, y) => y.usd - x.usd);
  }
  return { total, byBucket };
}

/** One swap in a plan. Sells name a token amount; buys spend USDC. */
export interface Leg {
  side: "sell" | "buy";
  mint: string;
  symbol: string;
  usd: number;
  /** sells: tokens to sell */
  amount?: number;
  reason: string;
}

export interface Plan {
  kind: "rebalance" | "exit";
  legs: Leg[];
  notes: string[];
}

const usd = (x: number) => `$${x.toFixed(x >= 100 ? 0 : 2)}`;

/** Sell `usdWanted` from a holding, as a token amount, keeping the SOL gas reserve. */
function sellLeg(h: Holding, usdWanted: number, reason: string): Leg | null {
  const price = h.amount > 0 ? h.usd / h.amount : 0;
  if (price <= 0) return null;
  const sellable = h.mint === SOL_MINT ? Math.max(0, h.amount - SOL_GAS_RESERVE) : h.amount;
  const amount = Math.min(sellable, usdWanted / price);
  if (amount <= 0) return null;
  return { side: "sell", mint: h.mint, symbol: h.symbol, usd: amount * price, amount, reason };
}

/**
 * Trades that bring each bucket back to its target: overweight buckets sell (largest holding first)
 * into USDC, then underweight buckets buy with that USDC: their largest holding, or SOL / USDC.
 * Buckets within `driftPct` points of target, and legs under `minTradeUsd`, are left alone.
 */
export function rebalancePlan(
  holdings: Holding[],
  targets: Targets,
  opts: { driftPct?: number; minTradeUsd?: number; stockMints?: ReadonlySet<string> } = {},
): Plan {
  const drift = opts.driftPct ?? 5;
  const minUsd = opts.minTradeUsd ?? 5;
  const a = allocate(holdings, opts.stockMints);
  const notes: string[] = [];
  const legs: Leg[] = [];
  const sum = BUCKETS.reduce((s, b) => s + (targets[b] ?? 0), 0);
  if (a.total <= 0) return { kind: "rebalance", legs, notes: ["Nothing to rebalance: no priced holdings."] };
  if (Math.abs(sum - 100) > 0.5) return { kind: "rebalance", legs, notes: [`Targets add up to ${sum}%, not 100%.`] };

  for (const b of BUCKETS) {
    const gap = a.byBucket[b].pct - targets[b];
    if (gap <= drift) continue;
    let toSell = (gap / 100) * a.total;
    for (const h of a.byBucket[b].holdings) {
      if (toSell < minUsd || b === "stable") break; // overweight stables just fund the buys
      const leg = sellLeg(h, toSell, `${BUCKET_LABEL[b]} ${a.byBucket[b].pct.toFixed(0)}% vs target ${targets[b]}%`);
      if (leg && leg.usd >= minUsd) {
        legs.push(leg);
        toSell -= leg.usd;
      }
    }
  }
  for (const b of BUCKETS) {
    if (b === "stable") continue;
    const gap = targets[b] - a.byBucket[b].pct;
    if (gap <= drift) continue;
    const want = (gap / 100) * a.total;
    if (want < minUsd) continue;
    const pick = a.byBucket[b].holdings[0] ?? (b === "sol" ? { mint: SOL_MINT, symbol: "SOL", amount: 0, usd: 0 } : null);
    if (!pick) {
      notes.push(`${BUCKET_LABEL[b]} is ${gap.toFixed(0)} points under target, but you hold nothing there to add to: pick a token and buy it yourself.`);
      continue;
    }
    legs.push({ side: "buy", mint: pick.mint, symbol: pick.symbol, usd: want, reason: `${BUCKET_LABEL[b]} ${a.byBucket[b].pct.toFixed(0)}% vs target ${targets[b]}%` });
  }
  const sells = legs.filter((l) => l.side === "sell").reduce((s, l) => s + l.usd, 0);
  const buys = legs.filter((l) => l.side === "buy").reduce((s, l) => s + l.usd, 0);
  const cash = a.byBucket.stable.usd;
  if (buys > sells + cash + 0.01) notes.push(`Buys (${usd(buys)}) need more USDC than the sells raise plus what you hold (${usd(sells + cash)}): they'll be trimmed when quoted.`);
  if (!legs.length && !notes.length) notes.push(`Every bucket is within ${drift} points of its target.`);
  return { kind: "rebalance", legs: [...legs.filter((l) => l.side === "sell"), ...legs.filter((l) => l.side === "buy")], notes };
}

/**
 * Move `sharePct` of every risk position into USDC, biggest first. `only` limits it to some mints.
 * SOL keeps a gas reserve. Stables are untouched.
 */
export function exitPlan(holdings: Holding[], sharePct: number, opts: { only?: string[]; minTradeUsd?: number } = {}): Plan {
  const share = Math.min(100, Math.max(1, sharePct)) / 100;
  const minUsd = opts.minTradeUsd ?? 1;
  const legs: Leg[] = [];
  for (const h of [...holdings].sort((a, b) => b.usd - a.usd)) {
    if (STABLE_MINTS.has(h.mint) || !(h.usd > 0)) continue;
    if (opts.only && !opts.only.includes(h.mint)) continue;
    const leg = sellLeg(h, h.usd * share, `move ${Math.round(share * 100)}% to USDC`);
    if (leg && leg.usd >= minUsd) legs.push(leg);
  }
  const notes = legs.length ? [] : ["Nothing to move: no risk positions above the minimum."];
  return { kind: "exit", legs, notes };
}

/* --------------------------------------------------------- danger */

export interface ProtectSettings {
  /** Alert when the portfolio is this far (%) below its 24h peak. */
  drawdownPct: number;
  /** Alert when the portfolio or SOL falls this much (%) within an hour. */
  crashPct: number;
  /** Alert when a position is this far (%) below its entry. */
  positionLossPct: number;
  /** Share of each risk position the prepared exit moves to USDC. */
  exitSharePct: number;
}
export const DEFAULT_PROTECT: ProtectSettings = { drawdownPct: 10, crashPct: 6, positionLossPct: 25, exitSharePct: 50 };

export interface Danger {
  key: string;
  kind: "drawdown" | "crash" | "position";
  severity: "notice" | "alert";
  text: string;
  /** mints the suggested exit should cover (all risk positions when absent) */
  mints?: string[];
}

export interface Sample {
  at: number;
  usd: number;
}

const HOUR = 3_600_000;

/** The value `ms` ago (the sample closest before it), or null without history that old. */
function valueAgo(series: Sample[], now: number, ms: number): number | null {
  let best: Sample | null = null;
  for (const s of series) if (s.at <= now - ms && (!best || s.at > best.at)) best = s;
  return best && now - ms - best.at < 20 * 60_000 ? best.usd : null;
}

export function dangers(
  input: {
    now: number;
    /** portfolio value samples, any order */
    value: Sample[];
    /** SOL price samples */
    sol: Sample[];
    /** open positions with their average entry */
    positions: { mint: string; symbol: string; entry: number; price: number; usd: number }[];
  },
  s: ProtectSettings,
): Danger[] {
  const out: Danger[] = [];
  const { now } = input;
  const hourKey = Math.floor(now / HOUR);
  const current = input.value.reduce<Sample | null>((a, b) => (!a || b.at > a.at ? b : a), null);

  if (current && current.usd > 0) {
    const day = input.value.filter((x) => now - x.at <= 24 * HOUR);
    const peak = Math.max(...day.map((x) => x.usd));
    const dd = peak > 0 ? (1 - current.usd / peak) * 100 : 0;
    if (dd >= s.drawdownPct) {
      out.push({
        key: `dd:${Math.floor(dd / 5)}:${Math.floor(now / (6 * HOUR))}`,
        kind: "drawdown",
        severity: dd >= s.drawdownPct * 1.5 ? "alert" : "notice",
        text: `Portfolio is ${dd.toFixed(1)}% below its 24h peak ($${peak.toFixed(0)} → $${current.usd.toFixed(0)})`,
      });
    }
    const hourAgo = valueAgo(input.value, now, HOUR);
    if (hourAgo && hourAgo > 0) {
      const drop = (1 - current.usd / hourAgo) * 100;
      if (drop >= s.crashPct) {
        out.push({ key: `crash:pf:${hourKey}`, kind: "crash", severity: "alert", text: `Portfolio down ${drop.toFixed(1)}% in the last hour` });
      }
    }
  }
  const solNow = input.sol.reduce<Sample | null>((a, b) => (!a || b.at > a.at ? b : a), null);
  const solHour = valueAgo(input.sol, now, HOUR);
  if (solNow && solHour) {
    const drop = (1 - solNow.usd / solHour) * 100;
    if (drop >= s.crashPct) {
      out.push({ key: `crash:sol:${hourKey}`, kind: "crash", severity: "alert", text: `SOL down ${drop.toFixed(1)}% in the last hour ($${solHour.toFixed(2)} → $${solNow.usd.toFixed(2)})` });
    }
  }
  for (const p of input.positions) {
    if (!(p.entry > 0) || !(p.price > 0) || p.usd < 1) continue;
    const loss = (1 - p.price / p.entry) * 100;
    if (loss >= s.positionLossPct) {
      out.push({
        key: `pos:${p.mint}:${Math.floor(loss / 10)}`,
        kind: "position",
        severity: loss >= s.positionLossPct * 1.6 ? "alert" : "notice",
        text: `${p.symbol} is ${loss.toFixed(0)}% below your entry ($${p.entry.toPrecision(4)} → $${p.price.toPrecision(4)})`,
        mints: [p.mint],
      });
    }
  }
  return out;
}

/** Average entry per mint from filled buys in the journal (sells reduce size, not the average). */
export function entries(
  journal: { mint?: string; side: "buy" | "sell"; status: string; entryPrice?: number; inAmount: number; outAmount: number; mode: string }[],
  mode: "paper" | "live",
): Record<string, number> {
  const acc: Record<string, { qty: number; cost: number }> = {};
  for (const e of [...journal].reverse()) {
    if (e.status !== "filled" || e.mode !== mode || !e.mint || !e.entryPrice) continue;
    const a = (acc[e.mint] ??= { qty: 0, cost: 0 });
    if (e.side === "buy") {
      a.qty += e.outAmount;
      a.cost += e.outAmount * e.entryPrice;
    } else {
      const sold = Math.min(a.qty, e.inAmount);
      const avg = a.qty > 0 ? a.cost / a.qty : 0;
      a.qty -= sold;
      a.cost -= sold * avg;
    }
  }
  return Object.fromEntries(Object.entries(acc).filter(([, a]) => a.qty > 1e-12).map(([m, a]) => [m, a.cost / a.qty]));
}

/** Paper positions from the journal: net tokens per mint from paper fills. */
export function paperHoldings(
  journal: { mode: string; status: string; input: { mint: string; symbol: string }; output: { mint: string; symbol: string }; inAmount: number; outAmount: number }[],
): { mint: string; symbol: string; amount: number }[] {
  const net = new Map<string, { symbol: string; amount: number }>();
  for (const e of journal) {
    if (e.mode !== "paper" || e.status !== "filled") continue;
    const o = net.get(e.output.mint) ?? { symbol: e.output.symbol, amount: 0 };
    o.amount += e.outAmount;
    net.set(e.output.mint, o);
    const i = net.get(e.input.mint) ?? { symbol: e.input.symbol, amount: 0 };
    i.amount -= e.inAmount;
    net.set(e.input.mint, i);
  }
  // Paper buys are paid from an imaginary USDC account, so its balance can go negative: drop it.
  return [...net].filter(([, v]) => v.amount > 1e-9).map(([mint, v]) => ({ mint, symbol: v.symbol, amount: v.amount }));
}
